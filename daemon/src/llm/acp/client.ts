import { shoreLog } from "../../log.ts";
import { AbortError } from "../abort.ts";
import type {
  AcpContent,
  AcpExit,
  AcpWire,
  PermissionOutcome,
  PermissionRequest,
  PromptResult,
  SessionListener,
  SessionUpdate,
} from "./types.ts";

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface Incoming {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

interface Waiter {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface PromptOptions {
  signal?: AbortSignal | undefined;
  cancelGraceMs: number;
}

const METHOD_NOT_FOUND = -32601;
const CANCELLED: PermissionOutcome = { outcome: "cancelled" };

export const ACP_END_WITHIN_MS = 5000;

export class AcpError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(method: string, error: RpcError) {
    super(`${method}: ${error.message}`);
    this.name = "AcpError";
    this.code = error.code;
    this.data = error.data;
  }
}

export class AcpClosed extends Error {
  readonly exit: AcpExit;

  constructor(exit: AcpExit) {
    const said = exit.stderr.trim();
    super(`the agent process ended with exit code ${String(exit.code)}${said === "" ? "" : `: ${said}`}`);
    this.name = "AcpClosed";
    this.exit = exit;
  }
}

export class AcpClient {
  readonly #wire: AcpWire;
  readonly #waiters = new Map<number | string, Waiter>();
  readonly #sessions = new Map<string, SessionListener>();
  readonly finished: Promise<AcpClosed>;
  readonly #quiet: (quiet: boolean) => void;
  #nextId = 1;
  #latest: Incoming | undefined;
  #closed: AcpClosed | undefined;
  #forcing: ReturnType<typeof setTimeout> | undefined;

  constructor(wire: AcpWire, quiet: (quiet: boolean) => void = () => {}) {
    this.#wire = wire;
    this.#quiet = quiet;
    this.finished = this.#read();
  }

  get inFlight(): number {
    return this.#waiters.size;
  }

  get latest(): unknown {
    return this.#latest;
  }

  request<T>(method: string, params: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.#closed !== undefined) throw this.#closed;
      const id = this.#nextId++;
      this.#waiters.set(id, { method, resolve: resolve as Waiter["resolve"], reject });
      if (this.#waiters.size === 1) this.#quiet(false);
      this.#send({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.#send({ method, params });
  }

  listen(sessionId: string, listener: SessionListener): () => void {
    this.#sessions.set(sessionId, listener);
    return () => {
      this.#sessions.delete(sessionId);
    };
  }

  async prompt(sessionId: string, prompt: AcpContent[], listener: SessionListener, options: PromptOptions): Promise<PromptResult> {
    const { signal } = options;
    if (signal?.aborted) throw new AbortError();
    let stalled: ReturnType<typeof setTimeout> | undefined;
    const cancel = (): void => {
      this.notify("session/cancel", { sessionId });
      stalled = setTimeout(() => {
        this.close();
      }, options.cancelGraceMs);
    };
    signal?.addEventListener("abort", cancel);
    const stop = this.listen(sessionId, {
      update: (update) => {
        listener.update(update);
      },
      permission: (request) => (signal?.aborted ? CANCELLED : listener.permission(request)),
    });
    try {
      return await this.request<PromptResult>("session/prompt", { sessionId, prompt });
    } finally {
      clearTimeout(stalled);
      signal?.removeEventListener("abort", cancel);
      stop();
    }
  }

  close(): void {
    this.#wire.kill();
    if (this.#closed !== undefined) return;
    this.#forcing ??= setTimeout(() => {
      this.#wire.kill("SIGKILL");
    }, ACP_END_WITHIN_MS);
    this.#forcing.unref();
  }

  #send(message: Incoming): void {
    this.#wire.write(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  async #read(): Promise<AcpClosed> {
    try {
      for await (const line of this.#wire.lines) this.#receive(line);
    } catch (error) {
      shoreLog.warn(`acp: reading from the agent failed: ${String(error)}`);
      this.close();
    }
    const closed = new AcpClosed(await this.#wire.exited);
    clearTimeout(this.#forcing);
    this.#closed = closed;
    for (const waiter of this.#waiters.values()) waiter.reject(closed);
    this.#waiters.clear();
    return closed;
  }

  #receive(line: string): void {
    try {
      const message = JSON.parse(line) as Incoming;
      this.#latest = message;
      this.#dispatch(message);
    } catch (error) {
      shoreLog.warn(`acp: could not handle a line from the agent: ${String(error)}`);
    }
  }

  #dispatch(message: Incoming): void {
    const { id, method } = message;
    if (method === undefined) {
      const waiter = this.#waiters.get(id as number);
      this.#waiters.delete(id as number);
      if (this.#waiters.size === 0) this.#quiet(true);
      if (message.error === undefined) waiter?.resolve(message.result);
      else waiter?.reject(new AcpError(waiter.method, message.error));
      return;
    }
    if (id !== undefined) void this.#answer(id, method, message.params);
    else if (method === "session/update") {
      const { sessionId, update } = message.params as { sessionId: string; update: SessionUpdate };
      this.#sessions.get(sessionId)?.update(update);
    }
  }

  async #answer(id: number | string, method: string, params: unknown): Promise<void> {
    if (method !== "session/request_permission") {
      this.#send({ id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } });
      return;
    }
    const request = params as PermissionRequest;
    let outcome = CANCELLED;
    try {
      outcome = (await this.#sessions.get(request.sessionId)?.permission(request)) ?? CANCELLED;
    } catch (error) {
      shoreLog.warn(`acp: answering a permission request failed: ${String(error)}`);
    }
    this.#send({ id, result: { outcome } });
  }
}
