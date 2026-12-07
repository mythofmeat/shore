import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isCompiledDaemon } from "../llm/providers/claude_code.ts";

export const SELF_TURN_VAR = "SHORE_TURN";
export const SELF_COMMANDS = ["send", "thread", "wake", "triggers", "guide"] as const;
export type SelfCommand = (typeof SELF_COMMANDS)[number];

export interface SelfAnswer {
  output: string;
  failed: boolean;
}

export type SelfRun = (command: SelfCommand, input: Record<string, unknown>) => Promise<SelfAnswer>;

export interface SelfCall {
  command: string;
  input: Record<string, unknown>;
}

export interface OpenSelfTurn {
  env: Record<string, string>;
  close: () => void;
}

export function isSelfCommand(name: unknown): name is SelfCommand {
  return (SELF_COMMANDS as readonly unknown[]).includes(name);
}

export type SelfServe = (handler: (request: Request) => Promise<Response>) => { url: string; close: () => void };

function serveOnLoopback(handler: (request: Request) => Promise<Response>): { url: string; close: () => void } {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  server.unref();
  return {
    url: `http://127.0.0.1:${String(server.port)}`,
    close: () => {
      void server.stop(true);
    },
  };
}

function parsedCall(raw: unknown): SelfCall | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { command, input } = raw as Record<string, unknown>;
  if (typeof command !== "string") return undefined;
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) return undefined;
  return { command, input: (input ?? {}) as Record<string, unknown> };
}

export class SelfDesk {
  readonly #turns = new Map<string, SelfRun>();
  readonly #serve: SelfServe;
  #served: { url: string; close: () => void } | undefined;

  constructor(serve: SelfServe = serveOnLoopback) {
    this.#serve = serve;
  }

  open(run: SelfRun): OpenSelfTurn {
    const token = randomUUID();
    this.#turns.set(token, run);
    this.#served ??= this.#serve((request) => this.#answer(request));
    return {
      env: { [SELF_TURN_VAR]: `${this.#served.url}/${token}` },
      close: () => {
        this.#turns.delete(token);
      },
    };
  }

  get openTurns(): number {
    return this.#turns.size;
  }

  close(): void {
    this.#turns.clear();
    this.#served?.close();
    this.#served = undefined;
  }

  async #answer(request: Request): Promise<Response> {
    const run = this.#turns.get(new URL(request.url).pathname.slice(1));
    if (run === undefined) return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const call = parsedCall(await request.json().catch(() => undefined));
    if (call === undefined || !isSelfCommand(call.command)) return new Response(null, { status: 400 });
    return Response.json(await run(call.command, call.input));
  }
}

let desk: SelfDesk | undefined;

export function selfDesk(): SelfDesk {
  desk ??= new SelfDesk();
  return desk;
}

export function closeSelfDesk(): void {
  desk?.close();
  desk = undefined;
}

function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

export function selfLauncher(compiled: boolean = isCompiledDaemon()): string {
  const command = compiled ? [process.execPath] : [process.execPath, join(import.meta.dir, "../main.ts")];
  return `#!/bin/sh\nexec ${command.map(quoted).join(" ")} "$@"\n`;
}

const LAUNCHER_FOLDER = "bin";
const OPEN_TO_ALL = 0o755;

export function selfLauncherDir(cacheDir: string, script: string = selfLauncher()): string {
  const folder = join(cacheDir, LAUNCHER_FOLDER);
  const path = join(folder, "shore");
  let current: string | undefined;
  try {
    current = readFileSync(path, "utf8");
  } catch {
    current = undefined;
  }
  if (current !== script) {
    mkdirSync(folder, { recursive: true });
    const temp = `${path}.${String(process.pid)}.tmp`;
    writeFileSync(temp, script, { mode: OPEN_TO_ALL });
    renameSync(temp, path);
  }
  if ((statSync(folder).mode & 0o777) !== OPEN_TO_ALL) chmodSync(folder, OPEN_TO_ALL);
  if ((statSync(path).mode & 0o777) !== OPEN_TO_ALL) chmodSync(path, OPEN_TO_ALL);
  return folder;
}
