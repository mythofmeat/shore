import { STATUS_CODES } from "node:http";

import type { OperationInput, OperationName, OperationResult } from "../operations/types.ts";
import type { ServerMessage } from "../protocol/server.ts";
import type { WebHello } from "../protocol/web.ts";
import { required } from "../util/required.ts";
import { baseUrl, DEFAULT_WEB_PORT, originOf } from "./address.ts";
import { DaemonError } from "./failure.ts";
import { field } from "./fields.ts";
import { credentialFor, signInsPath } from "./sign_ins.ts";
import { UnreadableResult } from "./skew.ts";
import { asClause, printConfigWarning, printServerError, Reported, type Terminal } from "./terminal.ts";

const HELLO_DEADLINE_MS = 10_000;
const STREAM_TYPE = "application/x-ndjson";
export const MAX_FRAME_BYTES = 128 * 1024 * 1024;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

function unanswered(url: URL, why: string): string {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  const scheme = url.protocol.slice(0, -1);
  const next = port === DEFAULT_WEB_PORT
    ? "Verify that the daemon is running, or specify its address with --addr"
    : `The default daemon port is ${String(DEFAULT_WEB_PORT)}: try ${scheme}://${url.hostname}:${String(DEFAULT_WEB_PORT)}, or verify that the daemon is running`;
  return `could not connect to ${scheme}://${url.hostname}:${String(port)} (${why}). ${next}`;
}

function timedOut(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

function aborted(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export async function reach(fetcher: Fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetcher(url, init);
  } catch (error) {
    if (timedOut(error)) throw new DaemonError("timeout", "daemon did not respond in time");
    if (init.signal?.aborted === true && aborted(error)) throw error;
    const why = (error as Error).message;
    throw new DaemonError("connect", URL.canParse(url) ? unanswered(new URL(url), why) : why);
  }
}

export function answeredStatus(status: number): string {
  return `daemon returned HTTP ${`${String(status)} ${STATUS_CODES[status] ?? ""}`.trim()}`;
}

async function refusal(response: Response, origin: string): Promise<DaemonError> {
  const problem: unknown = await response.json().catch(() => undefined);
  const { code, message, retry_after_ms: retry } = (typeof problem === "object" && problem !== null ? problem : {}) as Record<string, unknown>;
  if (typeof code !== "string" || typeof message !== "string") return new DaemonError("refused", answeredStatus(response.status));
  const retryAfterMs = typeof retry === "number" ? retry : undefined;
  if (code === "unauthorized") return new DaemonError("unauthorized", `${asClause(message.replace(/\.+$/, ""))}; run \`shore sign-in ${origin}\``);
  if (code === "provider_error") return new DaemonError("provider", message, retryAfterMs);
  if (code === "timeout") return new DaemonError("timeout", message, retryAfterMs);
  return new DaemonError("refused", message);
}

export async function checked(response: Response, origin: string): Promise<Response> {
  if (response.ok) return response;
  throw await refusal(response, origin);
}

function decoded(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new DaemonError("protocol", `daemon returned invalid UTF-8: ${String(error)}`);
  }
}

function joined(pending: Uint8Array, chunk: Uint8Array): Uint8Array {
  const both = new Uint8Array(pending.length + chunk.length);
  both.set(pending);
  both.set(chunk, pending.length);
  return both;
}

export async function* lines(body: ReadableStream<Uint8Array> | null, limit: number = MAX_FRAME_BYTES): AsyncGenerator<string> {
  let pending: Uint8Array = new Uint8Array(0);
  for await (const chunk of body ?? []) {
    if (pending.length + chunk.length > limit) throw new DaemonError("protocol", `daemon message exceeded maximum size of ${String(limit)} bytes`);
    pending = joined(pending, chunk);
    let end = pending.indexOf(10);
    while (end !== -1) {
      const line = decoded(pending.subarray(0, end + 1));
      pending = pending.slice(end + 1);
      if (line.trim() !== "") yield line;
      end = pending.indexOf(10);
    }
  }
  const rest = decoded(pending);
  if (rest.trim() !== "") yield rest;
}

function frame(line: string): ServerMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    throw new DaemonError("protocol", `daemon returned invalid JSON: ${String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || typeof (parsed as { type?: unknown }).type !== "string") throw new DaemonError("protocol", "daemon message missing required 'type' field");
  return parsed as ServerMessage;
}

function selection(character: string | undefined, thread: string | undefined): string {
  const query = new URLSearchParams();
  if (character !== undefined && character !== "") query.set("character", character);
  if (thread !== undefined && thread !== "") query.set("thread", thread);
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
}

export function helloFrom(value: unknown): Promise<WebHello> {
  return import("../browser/validators.generated.js").then(({ validWebHello }) => {
    if (!validWebHello(value)) throw new DaemonError("protocol", "invalid daemon handshake response");
    return value;
  });
}

export function helloDeadline(): AbortSignal {
  return AbortSignal.timeout(HELLO_DEADLINE_MS);
}

export class Connection {
  readonly base: string;
  readonly origin: string;
  readonly #token: string;
  readonly #fetch: Fetch;
  character: string | undefined;
  thread: string | undefined;
  daemonVersion: string | undefined;

  private constructor(addr: string, token: string, fetcher: Fetch) {
    this.base = baseUrl(addr);
    this.origin = originOf(addr);
    this.#token = token;
    this.#fetch = fetcher;
  }

  static async open(addr: string, terminal: Terminal, character?: string, thread?: string, fetcher: Fetch = fetch): Promise<{ connection: Connection; hello: WebHello }> {
    const connection = new Connection(addr, credentialFor(signInsPath(terminal.env), originOf(addr)), fetcher);
    const hello = await connection.hello(character, thread, helloDeadline());
    connection.character = hello.selected_character ?? undefined;
    connection.thread = hello.selected_thread ?? undefined;
    return { connection, hello };
  }

  #headers(more: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${this.#token}`, ...more };
  }

  async hello(character: string | undefined, thread: string | undefined, signal: AbortSignal): Promise<WebHello> {
    const response = await reach(this.#fetch, `${this.base}/api/hello${selection(character, thread)}`, { headers: this.#headers(), signal });
    this.daemonVersion = response.headers.get("shore-version") ?? undefined;
    return await helloFrom(await (await checked(response, this.origin)).json());
  }

  async *request(name: string, body: unknown, signal?: AbortSignal): AsyncGenerator<ServerMessage> {
    const response = await reach(this.#fetch, `${this.base}/api/op/${name}${selection(this.character, this.thread)}`, {
      method: "POST",
      headers: this.#headers({ accept: STREAM_TYPE, "content-type": "application/json" }),
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
    for await (const line of lines((await checked(response, this.origin)).body)) yield frame(line);
  }

  async cancel(): Promise<void> {
    try {
      const response = await this.#fetch(`${this.base}/api/op/cancel${selection(this.character, this.thread)}`, {
        method: "POST",
        headers: this.#headers({ "content-type": "application/json" }),
        body: "{}",
        signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
    } catch {}
  }

  async follow(): Promise<AsyncGenerator<ServerMessage>> {
    const response = await checked(await reach(this.#fetch, `${this.base}/api/events${selection(this.character, this.thread)}`, { headers: this.#headers() }), this.origin);
    return (async function* () {
      for await (const line of lines(response.body)) yield frame(line);
    })();
  }

  async data(name: string, args: unknown, terminal: Terminal): Promise<unknown> {
    for await (const message of this.request(name, args)) {
      if (message.type === "command_output" && message.name === name) return message.data;
      if (message.type === "error") {
        printServerError(terminal, message.message);
        throw new Reported(message.message);
      }
      if (message.type === "config_warning") printConfigWarning(terminal, message);
    }
    throw new DaemonError("disconnected", "connection to daemon lost");
  }

  async operation<N extends OperationName>(name: N, args: OperationInput<N>, terminal: Terminal): Promise<OperationResult<N>> {
    const data = await this.data(name, args, terminal);
    const { validOperationResult } = await import("../browser/operation_validators.generated.js");
    if (!validOperationResult(name, data)) throw new UnreadableResult(name, this.daemonVersion);
    return data;
  }

  async download(transfer: string): Promise<ReadableStream<Uint8Array>> {
    const response = await checked(await reach(this.#fetch, `${this.base}/api/transfers/${transfer}`, { headers: this.#headers() }), this.origin);
    return required(response.body);
  }

  async upload(body: ReadableStream<Uint8Array>): Promise<string> {
    const response = await checked(await reach(this.#fetch, `${this.base}/api/transfers`, {
      method: "POST",
      headers: this.#headers({ "content-type": "application/octet-stream" }),
      body,
    }), this.origin);
    const transfer = field(await response.json().catch(() => undefined), "transfer");
    if (typeof transfer !== "string") throw new Error("invalid upload response from daemon");
    return transfer;
  }

  async attach(id: string, body: ReadableStream<Uint8Array>): Promise<void> {
    const response = await reach(this.#fetch, `${this.base}/api/attachments/${id}`, {
      method: "PUT",
      headers: this.#headers({ "content-type": "application/octet-stream" }),
      body,
    });
    if (response.status === 404) throw new UnreadableResult("message", this.daemonVersion);
    await checked(response, this.origin);
  }

  async postWeb(path: string, body: unknown): Promise<unknown> {
    const response = await checked(await reach(this.#fetch, `${this.base}${path}`, {
      method: "POST",
      headers: this.#headers({ "content-type": "application/json" }),
      body: JSON.stringify(body),
    }), this.origin);
    if (response.status === 204) return undefined;
    try {
      return await response.json();
    } catch (error) {
      throw new DaemonError("protocol", `invalid response from ${path}: ${String(error)}`);
    }
  }
}

export async function probe(addr: string, deadlineMs: number, fetcher: Fetch = fetch): Promise<string> {
  const base = baseUrl(addr);
  const response = await reach(fetcher, `${base}/api/hello`, { signal: AbortSignal.timeout(deadlineMs) });
  const version = response.headers.get("shore-version");
  await response.body?.cancel();
  if (version === null) throw new DaemonError("protocol", `endpoint at ${base} is not a Shore daemon`);
  return version;
}
