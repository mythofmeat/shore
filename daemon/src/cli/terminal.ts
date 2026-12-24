import { createInterface } from "node:readline";

import { SELF_TURN_VAR } from "../tools/self_desk.ts";
import { typed } from "./keys.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export interface Terminal {
  readonly env: Env;
  readonly outIsTerminal: boolean;
  readonly errIsTerminal: boolean;
  readonly inIsTerminal: boolean;
  readonly columns?: number;
  out(text: string): void;
  err(text: string): void;
  readInput(): Promise<string>;
  readLine(): Promise<string>;
  readInterruptible(): Promise<string | undefined>;
  readSecret(prompt: string): Promise<string>;
}

export type Tone = "muted" | "heading" | "active" | "good" | "warn" | "bad" | "thinking";

const TONES: Readonly<Record<Tone, number>> = { muted: 8, heading: 15, active: 14, good: 10, warn: 11, bad: 9, thinking: 13 };

function setIn(env: Env, name: string): boolean {
  const value = env[name];
  return value !== undefined && value !== "";
}

export function decorates(env: Env, isTerminal: boolean): boolean {
  return setIn(env, "FORCE_COLOR") || isTerminal;
}

export function colourFor(env: Env, isTerminal: boolean): boolean {
  return !setIn(env, "NO_COLOR") && decorates(env, isTerminal);
}

export function paint(coloured: boolean, tone: Tone | number, text: string): string {
  return coloured ? `\u001B[38;5;${String(typeof tone === "number" ? tone : TONES[tone])}m${text}\u001B[0m` : text;
}

export function printError(terminal: Terminal, message: string): void {
  terminal.err(`${paint(colourFor(terminal.env, terminal.errIsTerminal), "bad", "error")}: ${message}\n`);
}

export function printWarning(terminal: Terminal, message: string): void {
  terminal.err(`${paint(colourFor(terminal.env, terminal.errIsTerminal), "warn", "warning")}: ${message}\n`);
}

export function asClause(message: string): string {
  return /^[A-Z][a-z]/.test(message) ? `${message.charAt(0).toLowerCase()}${message.slice(1)}` : message;
}

export function printServerError(terminal: Terminal, message: string): void {
  printError(terminal, asClause(message));
}

export function printConfigWarning(terminal: Terminal, warning: { readonly path: string; readonly character?: string | null | undefined; readonly message: string }): void {
  const whose = warning.character === undefined || warning.character === null ? "" : ` for ${warning.character}`;
  printWarning(terminal, `${warning.path}${whose} not applied: ${asClause(warning.message)}; keeping previous configuration`);
}

export function printJson(terminal: Terminal, data: unknown): void {
  const inTurn = terminal.env[SELF_TURN_VAR] !== undefined;
  terminal.out(`${JSON.stringify(data, (key, value: unknown) => inTurn && key === "cut_off" ? undefined : value, 2)}\n`);
}

export class Reported extends Error {}

export interface KeyInput {
  setRawMode(raw: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "end", listener: () => void): unknown;
}

export function readSecret(input: KeyInput, write: (text: string) => void, prompt: string): Promise<string> {
  write(prompt);
  input.setRawMode(true);
  input.resume();
  let secret = "";
  return new Promise<string>((resolve, reject) => {
    const finish = (): void => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.setRawMode(false);
      input.pause();
      write("\n");
    };
    const onData = (chunk: Buffer | string): void => {
      const next = typed(secret, String(chunk));
      if (next.kind === "typing") {
        secret = next.secret;
        return;
      }
      finish();
      if (next.kind === "entered") resolve(next.secret);
      else reject(new Error("cancelled; no changes made"));
    };
    const onEnd = (): void => {
      finish();
      reject(new Error("cancelled; no changes made"));
    };
    input.on("data", onData);
    input.on("end", onEnd);
  });
}

export function readLine(input: NodeJS.ReadableStream, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    const lines = createInterface({ input });
    lines.once("line", (line) => {
      resolve(line);
      lines.close();
    });
    lines.once("close", () => {
      resolve("");
    });
    signal?.addEventListener("abort", () => {
      lines.close();
    });
  });
}

export async function readInterruptibly(signals: Pick<NodeJS.EventEmitter, "once" | "off">, input: NodeJS.ReadableStream): Promise<string | undefined> {
  const stop = new AbortController();
  const interrupted = (): void => {
    stop.abort();
  };
  signals.once("SIGINT", interrupted);
  try {
    const line = await readLine(input, stop.signal);
    return stop.signal.aborted ? undefined : line;
  } finally {
    signals.off("SIGINT", interrupted);
  }
}

export function watchOutput(stream: Pick<NodeJS.EventEmitter, "on">, terminal: Terminal): () => boolean {
  let failed = false;
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE" || failed) return;
    failed = true;
    printError(terminal, error.message);
    process.exitCode = 1;
  });
  return () => failed;
}

export function processTerminal(): Terminal {
  const err = (text: string): void => {
    process.stderr.write(text);
  };
  return {
    env: process.env,
    outIsTerminal: process.stdout.isTTY,
    errIsTerminal: process.stderr.isTTY,
    inIsTerminal: process.stdin.isTTY,
    columns: process.stdout.columns,
    out: (text) => {
      process.stdout.write(text);
    },
    err,
    readInput: () => Bun.stdin.text(),
    readLine: () => readLine(process.stdin),
    readInterruptible: () => readInterruptibly(process, process.stdin),
    readSecret: (prompt) => readSecret(process.stdin, err, prompt),
  };
}
