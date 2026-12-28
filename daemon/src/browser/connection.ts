import type { ClientMessage } from "../protocol/client.ts";
import type { RequestFinished, ServerMessage } from "../protocol/server.ts";
import type { WebAttention, WebDeviceList, WebLogin, WebLoginCode, WebNewDevice, WebNotification, WebPushTarget, WebSessionInfo, WebSignInState } from "../protocol/web.ts";
import { validClientMessage, validWebAttentionCheck, validWebDeviceList, validWebLoginCode, validWebNewDevice, validWebNotification, validWebProblem, validWebPushKey, validWebSessionInfo, validWebSignInState } from "./validators.generated.js";
import { SyncState, type SyncSnapshot } from "./sync.ts";
import { parseServerFrame } from "./wire.ts";
import { randomUUID } from "./platform.ts";

export type ConnectionStatus = "idle" | "connecting" | "ready" | "reconnecting" | "signed_out" | "reload_required" | "error" | "stopped";
type RequestBody = Exclude<ClientMessage, { type: "hello" | "cancel" }>;
export type BrowserRequest = RequestBody extends infer R ? R extends RequestBody ? Omit<R, "rid"> : never : never;
export type ConnectionUpdate =
  | { kind: "status"; status: ConnectionStatus; detail: string }
  | { kind: "frame"; message: ServerMessage }
  | { kind: "future"; message: Record<string, unknown> & { type: string } }
  | { kind: "uncertain"; rid: string; request: BrowserRequest; selection: Readonly<SyncSnapshot> };

interface Pending {
  bytes: number;
  request: BrowserRequest;
  selection: Readonly<SyncSnapshot>;
  resolve: (result: RequestFinished) => void;
  reject: (reason: Error) => void;
}

export class InterruptedRequestError extends Error {
  constructor(readonly rid: string) {
    super("Connection interrupted. This request may have completed. Refresh and inspect its outcome before retrying.");
    this.name = "InterruptedRequestError";
  }
}

export interface BrowserConnectionOptions {
  origin: string;
  contract: string;
  protocol: number;
  character?: string | null;
  thread?: string | null;
  fetch?: (url: string, options: RequestInit) => Promise<Response>;
  socket?: (url: string, subprotocol: string) => WebSocket;
  inFront?: (character: string, thread: string) => boolean;
  notified?: (notification: WebNotification) => void;
  retryDelayMs?: number;
  handshakeTimeoutMs?: number;
}

const TICK_MS = 30_000;
const HISTORY_MS = 60_000;
const ASLEEP_MS = 90_000;

export class BrowserConnection {
  readonly #options: BrowserConnectionOptions;
  readonly #listeners = new Set<(update: ConnectionUpdate) => void>();
  readonly #pending = new Map<string, Pending>();
  #pendingBytes = 0;
  #status: ConnectionStatus = "idle";
  #detail = "";
  #sync: SyncState;
  #socket: WebSocket | undefined;
  #abort: AbortController | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #handshake: ReturnType<typeof setTimeout> | undefined;
  #renewal: ReturnType<typeof setTimeout> | undefined;
  #tick: ReturnType<typeof setTimeout> | undefined;
  #ran!: number;
  #generation = 0;
  #retries = 0;
  #wanted = false;
  #leaving = false;
  #hello!: boolean;
  #session: WebSessionInfo | undefined;

  constructor(options: BrowserConnectionOptions) {
    const origin = new URL(options.origin);
    if (origin.origin !== options.origin || !["http:", "https:"].includes(origin.protocol)) throw new Error("Browser connection requires an exact HTTP(S) origin");
    this.#options = options;
    this.#sync = new SyncState(0, options.character ?? null, options.thread ?? null);
  }

  get status(): ConnectionStatus { return this.#status; }
  get generation(): number { return this.#generation; }
  get detail(): string { return this.#detail; }
  get selection(): Readonly<SyncSnapshot> { return this.#sync.snapshot; }
  get pendingCount(): number { return this.#pending.size; }

  subscribe(listener: (update: ConnectionUpdate) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #emit(update: ConnectionUpdate): void { for (const listener of this.#listeners) listener(update); }
  #setStatus(status: ConnectionStatus, detail = ""): void {
    this.#status = status;
    this.#detail = detail;
    this.#emit({ kind: "status", status, detail });
  }

  async #post(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const fetcher = this.#options.fetch ?? ((url: string, options: RequestInit) => fetch(url, options));
    return fetcher(this.#options.origin + path, {
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      ...(signal === undefined ? {} : { signal }),
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  }

  async signInState(): Promise<WebSignInState> {
    const fetcher = this.#options.fetch ?? ((url: string, options: RequestInit) => fetch(url, options));
    const response = await fetcher(this.#options.origin + "/api/sign-in", {
      method: "GET", credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(this.#options.handshakeTimeoutMs ?? 10_000),
    });
    const body: unknown = await response.json();
    if (!response.ok) throw new Error(validWebProblem(body) ? body.message : "Could not reach the daemon");
    if (!validWebSignInState(body)) throw new Error("Unexpected response from daemon. Reload the page.");
    return body;
  }

  async choosePassword(password: string): Promise<void> {
    await this.#answer("/api/password", { password }, "Could not set the password");
  }

  async changePassword(current: string, password: string): Promise<void> {
    await this.#answer("/api/password", { current, password }, "Could not change the password");
  }

  async signIn(login: WebLogin, rejected?: string): Promise<void> {
    this.stop();
    const generation = this.#generation;
    const response = await this.#post("/api/login", login, AbortSignal.timeout(this.#options.handshakeTimeoutMs ?? 10_000));
    if (generation !== this.#generation) return;
    if (!response.ok) {
      const problem: unknown = await response.json();
      this.#setStatus("signed_out", response.status === 401 && rejected !== undefined ? rejected : validWebProblem(problem) ? problem.message : "Sign-in failed");
      throw new Error(this.#detail);
    }
    this.connect();
  }

  async loginCode(): Promise<WebLoginCode> {
    const response = await this.#post("/api/login-code", undefined, AbortSignal.timeout(this.#options.handshakeTimeoutMs ?? 10_000));
    const body: unknown = await response.json();
    if (!response.ok) throw new Error(validWebProblem(body) ? body.message : "Could not create a sign-in code");
    if (!validWebLoginCode(body)) throw new Error("Unexpected sign-in code response from daemon. Reload the page.");
    return body;
  }

  async #answer(path: string, body: unknown, failed: string): Promise<unknown> {
    const response = await this.#post(path, body, AbortSignal.timeout(this.#options.handshakeTimeoutMs ?? 10_000));
    const answer: unknown = response.status === 204 ? undefined : await response.json();
    if (!response.ok) throw new Error(validWebProblem(answer) ? answer.message : failed);
    return answer;
  }

  async devices(): Promise<WebDeviceList> {
    const body = await this.#answer("/api/devices/list", undefined, "Could not list signed-in devices");
    if (!validWebDeviceList(body)) throw new Error("Unexpected device list from daemon. Reload the page.");
    return body;
  }

  async pushKey(): Promise<string> {
    const body = await this.#answer("/api/push/key", undefined, "Could not fetch push public key");
    if (!validWebPushKey(body)) throw new Error("Unexpected push key from daemon. Reload the page.");
    return body.public_key;
  }

  async subscribePush(target: WebPushTarget): Promise<void> {
    await this.#answer("/api/push/subscribe", target, "Could not register push subscription");
  }

  async unsubscribePush(endpoint: string): Promise<void> {
    await this.#answer("/api/push/unsubscribe", { endpoint }, "Could not unregister push subscription");
  }

  async revokeDevice(id: string): Promise<void> {
    await this.#answer("/api/devices/revoke", { id }, "Could not revoke device");
  }

  async automationKey(name: string, operations: readonly string[]): Promise<WebNewDevice> {
    const body = await this.#answer("/api/devices/automation", { name, operations }, "Could not create automation key");
    if (!validWebNewDevice(body)) throw new Error("Unexpected automation key response from daemon. Reload the page.");
    return body;
  }

  async signOut(): Promise<void> {
    this.#leaving = true;
    const ended = await this.#post("/api/logout", undefined, AbortSignal.timeout(this.#options.handshakeTimeoutMs ?? 10_000)).then(({ ok, status }) => ok || status === 401, () => false);
    this.#leaving = false;
    if (!ended) throw new Error("Could not end server session. Try signing out again.");
    if (this.#status !== "stopped") this.#lost("signed_out", "");
  }

  connect(): void {
    if (this.#wanted) return;
    this.#wanted = true;
    this.#retries = 0;
    void this.#open();
  }

  reconnect(): void {
    this.#wanted = true;
    this.#lost("reconnecting", "Refreshing conversation state", true);
  }

  stop(): void {
    this.#lost("stopped", "Connection stopped");
  }

  #lost(status: ConnectionStatus, detail: string, immediately = false): void {
    this.#generation += 1;
    clearTimeout(this.#timer);
    clearTimeout(this.#handshake);
    clearTimeout(this.#renewal);
    clearTimeout(this.#tick);
    this.#abort?.abort();
    this.#socket?.close();
    const interrupted = [...this.#pending];
    this.#pending.clear();
    this.#pendingBytes = 0;
    this.#status = status;
    for (const [rid, pending] of interrupted) {
      pending.reject(new InterruptedRequestError(rid));
      this.#emit({ kind: "uncertain", rid, request: pending.request, selection: pending.selection });
    }
    this.#setStatus(status, detail);
    if (this.#wanted && status === "reconnecting") {
      const open = () => { void this.#open(); };
      this.#timer = immediately ? setTimeout(open) : setTimeout(open, Math.min((this.#options.retryDelayMs ?? 500) * 2 ** Math.min(this.#retries++, 5), 10_000));
    } else this.#wanted = false;
  }

  async #open(): Promise<void> {
    const generation = ++this.#generation;
    this.#setStatus(this.#retries === 0 ? "connecting" : "reconnecting");
    const controller = new AbortController();
    this.#abort = controller;
    this.#handshake = setTimeout(() => { this.#lost("reconnecting", "Connection setup timed out"); }, this.#options.handshakeTimeoutMs ?? 10_000);
    try {
      const response = await this.#post("/api/session", undefined, controller.signal);
      const body: unknown = await response.json();
      if (generation !== this.#generation) return;
      if (!response.ok) {
        const detail = validWebProblem(body) ? body.message : "Could not check the browser session";
        if (response.status === 401) { this.#lost("signed_out", ""); return; }
        this.#lost(response.status === 409 ? "reload_required" : response.status === 403 ? "error" : "reconnecting", detail);
        return;
      }
      if (!validWebSessionInfo(body)) { this.#lost("error", "The daemon returned an invalid session contract"); return; }
      if (body.contract !== this.#options.contract || body.protocol !== this.#options.protocol) {
        this.#lost("reload_required", "Shore was upgraded. Reload this page to continue."); return;
      }
      this.#session = body;
      this.#renewLater(generation, body.expires_at);
      const socket = (this.#options.socket ?? ((url, subprotocol) => new WebSocket(url, subprotocol)))(
        this.#options.origin.replace(/^http/, "ws") + "/api/swp", `shore-web-${String(body.protocol)}.${body.contract}`,
      );
      this.#socket = socket;
      this.#hello = false;
      const selected = this.#sync.snapshot;
      this.#sync = new SyncState(0, selected.character, selected.thread);
      socket.addEventListener("open", () => {
        if (generation !== this.#generation) return;
        socket.send(JSON.stringify({ type: "hello", client_type: "web", client_name: "shore-browser", capabilities: ["streaming", "history-deltas", "request-lifecycle", "multimodal-tool-results"], character: selected.character, thread: selected.thread } satisfies ClientMessage));
      });
      socket.addEventListener("message", (event) => {
        if (generation !== this.#generation) return;
        if (typeof event.data !== "string") { this.#lost("error", "The daemon sent an unsupported binary frame"); return; }
        this.#receive(event.data);
      });
      socket.addEventListener("close", (event) => {
        if (generation !== this.#generation) return;
        if (event.code === 4001 && this.#leaving) this.#lost("signed_out", "");
        else this.#lost(event.code === 4001 ? "signed_out" : event.code === 1008 || event.code === 1009 ? "error" : "reconnecting", event.reason || "Connection interrupted; refreshing state");
      });
      socket.addEventListener("error", () => {
        if (generation === this.#generation) this.#lost("reconnecting", "Could not connect to the daemon");
      });
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#lost("reconnecting", error instanceof Error ? error.message : "Could not connect to the daemon");
    }
  }

  #renewLater(generation: number, expiresAt: number): void {
    const delay = Math.max(1000, Math.min(12 * 60 * 60 * 1000, (expiresAt - Date.now()) / 2));
    this.#renewal = setTimeout(() => { void this.#renew(generation); }, delay);
  }

  async #renew(generation: number): Promise<void> {
    const response = await this.#post("/api/session", undefined, AbortSignal.timeout(this.#options.handshakeTimeoutMs ?? 10_000)).catch(() => undefined);
    const body: unknown = await response?.json().catch(() => undefined);
    if (generation !== this.#generation) return;
    if (response?.ok === true && validWebSessionInfo(body)) {
      this.#session = body;
      this.#renewLater(generation, body.expires_at);
    } else this.#renewal = setTimeout(() => { void this.#renew(generation); }, 60_000);
  }

  #receive(text: string): void {
    this.#ran = Date.now();
    const parsed = parseServerFrame(text);
    if (parsed.kind === "invalid") { this.#lost("error", parsed.reason); return; }
    if (parsed.kind === "future") {
      const sent: unknown = parsed.message;
      if (validWebAttentionCheck(sent)) this.#socket?.send(JSON.stringify({ type: "attention", id: sent.id, looking: this.#options.inFront?.(sent.character, sent.thread) ?? false } satisfies WebAttention));
      else if (validWebNotification(sent)) this.#options.notified?.(sent);
      else this.#emit(parsed);
      return;
    }
    const message = parsed.message;
    if (message.type === "shutdown") { this.#emit({ kind: "frame", message }); this.#lost("reconnecting", "Daemon is restarting"); return; }
    if (message.type === "hello") {
      if (this.#hello || message.v !== 1) { this.#lost("error", "Unexpected Shore handshake"); return; }
      this.#hello = true;
      clearTimeout(this.#handshake);
      this.#handshake = setTimeout(() => { this.#lost("reconnecting", "Connection setup timed out"); }, HISTORY_MS);
    } else if (!this.#hello) { this.#lost("error", "Expected the daemon hello before events"); return; }
    if (this.#status !== "ready" && message.type === "history") {
      if (message.delta !== null && message.delta !== undefined) { this.#lost("error", "Expected a full conversation after connecting"); return; }
      clearTimeout(this.#handshake);
      this.#retries = 0;
      this.#sync.observe(message);
      const generation = this.#generation;
      this.#emit({ kind: "frame", message });
      if (generation === this.#generation) { this.#watch(); this.#setStatus("ready"); }
      return;
    }
    const decision = this.#sync.observe(message);
    if (decision === "drop_stale") return;
    if (decision === "resync") { this.#lost("reconnecting", "Conversation updates were missed; refreshing state", true); return; }
    if (message.type === "request_finished") {
      const pending = this.#pending.get(message.rid);
      if (pending !== undefined) {
        this.#pendingBytes -= pending.bytes;
        pending.resolve(message);
      }
      this.#pending.delete(message.rid);
    }
    this.#emit({ kind: "frame", message });
  }

  awaits(rid: string | null | undefined): boolean { return this.#pending.has(rid ?? ""); }

  live(): boolean {
    if (this.#status === "ready" && Date.now() - this.#ran >= ASLEEP_MS) this.#lost("reconnecting", "Tab was suspended; reconnecting", true);
    return this.#status === "ready";
  }

  #watch(): void {
    this.#tick = setTimeout(() => { if (this.live()) { this.#ran = Date.now(); this.#watch(); } }, TICK_MS);
  }

  submit(request: BrowserRequest, rid = randomUUID()): { rid: string; finished: Promise<RequestFinished> } {
    const socket = this.#socket;
    const session = this.#session;
    if (session === undefined || !this.live() || socket === undefined) throw new Error("Wait for Shore to reconnect before sending");
    if (this.#pending.size >= Math.min(session.max_pending_requests, 32)) throw new Error("Wait for a pending request to finish");
    if (!validClientMessage(request)) throw new Error("Invalid conversation request fields");
    if (this.#pending.has(rid)) throw new Error("This request is already in flight");
    const text = JSON.stringify({ ...request, rid });
    const bytes = new TextEncoder().encode(text).byteLength;
    const byteLimit = Math.min(session.max_message_bytes, 32 * 1024 * 1024);
    if (bytes + socket.bufferedAmount > byteLimit || bytes + this.#pendingBytes > byteLimit) throw new Error("Request exceeds the browser connection limit");
    const finished = new Promise<RequestFinished>((resolve, reject) => {
      this.#pending.set(rid, { bytes, request: structuredClone(request), selection: this.#sync.snapshot, resolve, reject });
      this.#pendingBytes += bytes;
    });
    void finished.catch(() => {});
    try { socket.send(text); }
    catch { this.#lost("reconnecting", "Request delivery was interrupted"); }
    return { rid, finished };
  }

  cancel(): void {
    if (!this.live() || this.#socket === undefined) throw new Error("Cancellation needs an active connection");
    this.#socket.send(JSON.stringify({ type: "cancel" } satisfies ClientMessage));
  }
}
