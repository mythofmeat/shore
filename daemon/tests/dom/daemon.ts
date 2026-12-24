import { IDBFactory } from "fake-indexeddb";

import type { BrowserConnection } from "../../src/browser/connection.ts";
import type { WebRequestInfo } from "../../src/protocol/web.ts";

export interface SocketEvent { data?: unknown; code?: number; reason?: string }
export type Answer = (request: Record<string, unknown>) => unknown;

export const HOLD = Symbol("the daemon has not answered yet");

export const HELLO = { type: "hello", v: 1, server_name: "shore", characters: [{ name: "ada" }] };
export const HISTORY = { type: "history", messages: [], config: {}, revision: 1, selected_character: "ada", selected_thread: "story" };
export const LISTING = { character: "ada", threads: [{ id: "story", created_at: "2026-11-01T00:00:00Z", current: true }], current: "story" };

export function catalogue(request: Record<string, unknown>): unknown {
  switch (request["name"]) {
    case "discover_operations": return { operations: [], requests: [] };
    case "list_characters": return { characters: [{ name: "ada" }] };
    case "list_threads": return LISTING;
    case "all_threads": return { characters: [{ character: "ada", threads: LISTING.threads }] };
    case "list_projects": return { character: "ada", projects: [] };
    case "list_reminders": return { character: "ada", reminders: [] };
    case "halt": return { halted: false };
    case "running": return { work: [] };
    case "context_use": return { thread: "story", turns: 0, message_tokens: 0, message_budget: 100_000, room: "enough" };
    default: return undefined;
  }
}

export class FakeSocket {
  static opened: FakeSocket[] = [];
  static answering: Answer = catalogue;
  readonly sent: Record<string, unknown>[] = [];
  readonly #listeners = new Map<string, ((event: SocketEvent) => void)[]>();
  readonly #unfinished = new Map<unknown, unknown>();
  bufferedAmount = 0;
  answer: Answer = FakeSocket.answering;

  constructor(readonly url: string, readonly protocol: string) { FakeSocket.opened.push(this); }
  addEventListener(type: string, listener: (event: SocketEvent) => void): void { this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]); }
  close(): void { this.fire("closed-by-page"); }
  fire(type: string, event: SocketEvent = {}): void { for (const listener of this.#listeners.get(type) ?? []) listener(event); }
  receive(frame: unknown): void {
    const { type, rid } = frame as { type?: unknown; rid?: unknown };
    if (type === "request_finished") this.#unfinished.delete(rid);
    this.fire("message", { data: JSON.stringify(frame) });
  }

  endUnfinished(): void {
    const unfinished = Array.from(this.#unfinished);
    for (const [rid, type] of unfinished) this.receive({ type: "request_finished", rid, outcome: type === "message" || type === "regen" ? "completed" : "cancelled" });
  }

  send(text: string): void {
    const request = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(request);
    if ("rid" in request) this.#unfinished.set(request["rid"], request["type"]);
    if (request["type"] !== "command") return;
    let data: unknown;
    try { data = this.answer(request); } catch (error) {
      queueMicrotask(() => { this.receive({ type: "request_finished", rid: request["rid"], outcome: "failed", error: { code: "internal_error", message: (error as Error).message } }); });
      return;
    }
    if (data === undefined || data === HOLD) return;
    queueMicrotask(() => {
      this.receive({ type: "command_output", rid: request["rid"], name: request["name"], data });
      this.receive({ type: "request_finished", rid: request["rid"], outcome: "completed" });
    });
  }
}

export class FakeUpload {
  static started: FakeUpload[] = [];
  static held = false;
  readonly upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
  onloadend: (() => void) | null = null;
  status = 0;
  asked = "";
  aborted = false;
  body = new Blob();

  open(method: string, url: string): void { this.asked = `${method} ${url}`; }
  send(body: Blob): void {
    this.body = body;
    FakeUpload.started.push(this);
    if (!FakeUpload.held) queueMicrotask(() => { this.arrive(); });
  }
  sent(bytes: number): void { this.upload.onprogress?.({ loaded: bytes }); }
  arrive(): void { this.sent(this.body.size); this.end(204); }
  end(status: number): void { this.status = status; this.onloadend?.(); }
  abort(): void { this.aborted = true; this.end(0); }
}

export const keptSettings = { values: {} as Record<string, string>, lists: 0, saves: [] as Record<string, string>[] };

export function forgetKeptSettings(): void { Object.assign(keptSettings, { values: {}, lists: 0, saves: [] }); }

export const daemonRequests: WebRequestInfo[] = [];

async function answerPage(path: string, init: RequestInit = {}): Promise<Response> {
  await Promise.resolve();
  if (path === "/api/requests/list") return Response.json({ requests: daemonRequests, max_records: 32, max_result_bytes: 65_536 });
  if (path === "/api/preferences/list") keptSettings.lists += 1;
  else if (path === "/api/preferences") {
    const { values } = JSON.parse(init.body as string) as { values: Record<string, string> };
    keptSettings.saves.push(values);
    keptSettings.values = { ...keptSettings.values, ...values };
  } else return Response.json({ contract: "c1", protocol: 2, expires_at: Date.now() + 3_600_000, max_message_bytes: 1_000_000, max_pending_requests: 32 });
  return Response.json({ values: keptSettings.values });
}

export function replace(restores: (() => void)[], target: object, key: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restores.push(() => { if (original === undefined) Reflect.deleteProperty(target, key); else Object.defineProperty(target, key, original); });
}

export async function connect(connection: BrowserConnection, restores: (() => void)[], answer: Answer = catalogue): Promise<FakeSocket> {
  replace(restores, globalThis, "fetch", answerPage);
  replace(restores, globalThis, "WebSocket", FakeSocket);
  replace(restores, globalThis, "XMLHttpRequest", FakeUpload);
  replace(restores, globalThis, "indexedDB", new IDBFactory());
  replace(restores, navigator, "locks", undefined);
  replace(restores, FakeSocket, "answering", answer);
  connection.connect();
  await Bun.sleep(5);
  const socket = FakeSocket.opened.at(-1);
  if (socket === undefined) throw new Error("no socket was opened");
  socket.fire("open");
  socket.receive(HELLO);
  socket.receive(HISTORY);
  await Bun.sleep(5);
  return socket;
}
