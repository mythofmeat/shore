import { join } from "node:path";

import { AbortError } from "./llm/abort.ts";
import type { SidecarProvider, SidecarRequest, StreamEvent } from "./llm/types.ts";
import { shoreLog } from "./log.ts";
import type { HaltState } from "./protocol/operations.ts";
import { deleteDocument, readDocument, writeDocument } from "./storage/documents.ts";

export const HALT_STATE = "halt.json";

export const HALTED_MESSAGE =
  "Shore is stopped, so it calls no model and starts no wake or schedule check. Run `shore resume`, or press Resume in the web UI, to start it again.";

export class HaltedError extends AbortError {
  constructor() {
    super(HALTED_MESSAGE);
  }
}

function storedSince(dataDir: string): string | undefined {
  let raw: string | undefined;
  try {
    raw = readDocument(join(dataDir, HALT_STATE));
  } catch (error) {
    shoreLog.error(`shore: could not read whether Shore was stopped, so it starts stopped: ${String(error)}`);
    return new Date().toISOString();
  }
  if (raw === undefined) return undefined;
  try {
    const since = (JSON.parse(raw) as { since?: unknown }).since;
    if (typeof since === "string" && !Number.isNaN(Date.parse(since))) return since;
  } catch {
  }
  return new Date().toISOString();
}

export class Halt {
  readonly #dataDir: string | undefined;
  readonly #listeners = new Set<(state: HaltState) => void>();
  #since: string | undefined;
  #controller = new AbortController();

  constructor(dataDir?: string, since?: string) {
    this.#dataDir = dataDir;
    this.#since = since;
    if (since !== undefined) this.#controller.abort(new HaltedError());
  }

  static load(dataDir: string): Halt {
    const since = storedSince(dataDir);
    if (since !== undefined) shoreLog.warn(`shore: STOPPED since ${since}; no model calls, wakes or schedule checks until it is resumed`);
    return new Halt(dataDir, since);
  }

  get halted(): boolean {
    return this.#since !== undefined;
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  state(): HaltState {
    return this.#since === undefined ? { halted: false } : { halted: true, since: this.#since };
  }

  refuse(): void {
    if (this.halted) throw new HaltedError();
  }

  onChange(listener: (state: HaltState) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  set(on: boolean, now: number = Date.now()): HaltState {
    if (on === this.halted) return this.state();
    if (on) {
      const since = new Date(now).toISOString();
      this.#since = since;
      this.#persist(() => { if (this.#dataDir !== undefined) writeDocument(join(this.#dataDir, HALT_STATE), JSON.stringify({ since })); });
      this.#controller.abort(new HaltedError());
      shoreLog.warn("shore: STOPPED; every model call in flight was cut off, and none, nor any wake or schedule check, starts until Shore is resumed");
    } else {
      this.#persist(() => { if (this.#dataDir !== undefined) deleteDocument(join(this.#dataDir, HALT_STATE)); });
      this.#since = undefined;
      this.#controller = new AbortController();
      shoreLog.info("shore: resumed; model calls, wakes and schedule checks may start again");
    }
    const state = this.state();
    for (const listener of this.#listeners) {
      try {
        listener(state);
      } catch (error) {
        shoreLog.error(`shore: acting on a stop or resume failed: ${String(error)}`);
      }
    }
    return state;
  }

  #persist(write: () => void): void {
    try {
      write();
    } catch (error) {
      shoreLog.error(`shore: could not save whether Shore is stopped, so a restart may not keep it: ${String(error)}`);
    }
  }
}

function within(halt: Halt, signal: AbortSignal | undefined): AbortSignal {
  return signal === undefined ? halt.signal : AbortSignal.any([signal, halt.signal]);
}

async function* refusedWhileHalted(halt: Halt, events: () => AsyncIterable<StreamEvent>): AsyncIterable<StreamEvent> {
  halt.refuse();
  yield* events();
}

export function haltableProvider(provider: SidecarProvider, halt: Halt): SidecarProvider {
  const streamWithTools = provider.streamWithTools?.bind(provider);
  return {
    ...(streamWithTools === undefined ? {} : {
      streamWithTools: (req: SidecarRequest, tools, signal, options) =>
        refusedWhileHalted(halt, () => streamWithTools(req, tools, within(halt, signal), options)),
    } satisfies Pick<SidecarProvider, "streamWithTools">),
    stream: (req, signal) => refusedWhileHalted(halt, () => provider.stream(req, within(halt, signal))),
    generate: async (req, signal) => {
      halt.refuse();
      return await provider.generate(req, within(halt, signal));
    },
    ...(provider.planLimits === undefined ? {} : { planLimits: provider.planLimits.bind(provider) }),
    ...(provider.signIn === undefined ? {} : { signIn: provider.signIn.bind(provider) }),
    ...(provider.agyAccount === undefined ? {} : { agyAccount: provider.agyAccount.bind(provider) }),
  };
}

export function haltableProviders<K extends string>(
  providers: Partial<Record<K, SidecarProvider>>,
  halt: Halt,
): Partial<Record<K, SidecarProvider>> {
  const wrapped = new Map<SidecarProvider, SidecarProvider>();
  const out: Partial<Record<K, SidecarProvider>> = {};
  for (const [key, provider] of Object.entries(providers) as [K, SidecarProvider][]) {
    let guarded = wrapped.get(provider);
    if (guarded === undefined) {
      guarded = haltableProvider(provider, halt);
      wrapped.set(provider, guarded);
    }
    out[key] = guarded;
  }
  return out;
}
