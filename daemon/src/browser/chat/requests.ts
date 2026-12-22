import type { BrowserConnection } from "../connection.ts";
import type { RequestFinished } from "../../protocol/server.ts";
import { randomUUID } from "../platform.ts";
import { conversationRequest, type Attachment } from "../request_forms.ts";
import { toasts } from "../ui/toast.tsx";

export interface ConversationScope { character: string | null; thread: string | null }
export interface RegenChoice { anotherTake?: boolean; reason?: string; tags?: readonly string[] }

export interface Outgoing { readonly text: string; readonly files: readonly Attachment[]; percent: number }

type ReplyRequest = "message" | "regen";
interface Sent { scope: ConversationScope; regen: boolean; accepted: (() => void) | undefined; taken: boolean; started: boolean; outgoing: Outgoing | undefined }
interface Failure { text: string; again: { name: ReplyRequest; values: Record<string, unknown> } }

const MODEL_FAILURES: ReadonlySet<string | undefined> = new Set(["provider_error", "timeout", "internal_error"]);

const scopeKey = ({ character, thread }: ConversationScope): string => JSON.stringify([character, thread]);

export class ConversationRequests {
  #active: ReadonlySet<string> = new Set();
  readonly #sent = new Map<string, Sent>();
  readonly #failures = new Map<string, Failure>();
  readonly #listeners = new Set<() => void>();
  constructor(readonly connection: BrowserConnection, readonly sendFile: (id: string, file: Blob, over: AbortSignal, progress: (bytes: number) => void) => Promise<void>, readonly failed: (scope: ConversationScope, text: string) => void = () => {}) {
    connection.subscribe((update) => {
      if (update.kind !== "frame") return;
      const message = update.message;
      if (message.type === "request_accepted") {
        const sent = this.#sent.get(message.rid);
        sent?.accepted?.();
        if (sent !== undefined) { sent.accepted = undefined; sent.taken = true; }
        if (sent?.outgoing !== undefined) { sent.outgoing = undefined; this.#set(new Set(this.#active)); }
      }
      if (message.type === "stream_start") this.dismissFailure(connection.selection);
      if (message.type !== "stream_start" && message.type !== "stream_chunk" && message.type !== "stream_end") return;
      const sent = typeof message.rid === "string" ? this.#sent.get(message.rid) : undefined;
      if (sent === undefined || sent.started) return;
      sent.started = true;
      this.#set(new Set(this.#active));
    });
  }
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  getSnapshot = (): ReadonlySet<string> => this.#active;
  #set(active: ReadonlySet<string>): void { this.#active = active; this.#tell(); }
  #tell(): void { for (const listener of this.#listeners) listener(); }
  #within(rid: string, scope: ConversationScope | undefined): boolean {
    if (scope === undefined) return true;
    const sent = this.#sent.get(rid)?.scope;
    return sent !== undefined && sent.character === scope.character && sent.thread === scope.thread;
  }
  async submit(name: ReplyRequest, values: Record<string, unknown>, { rid: chosen, accepted, files = [] }: { rid?: string; accepted?: () => void; files?: readonly Attachment[] } = {}): Promise<RequestFinished> {
    const uploads = files.map((file) => ({ ...file, upload: randomUUID() }));
    const request = conversationRequest(name, uploads.length === 0 ? values : { ...values, image_data: uploads.map(({ filename, mime_type, upload }) => ({ filename, mime_type, upload })) });
    const { character, thread } = this.connection.selection;
    const { rid, finished } = this.connection.submit(request, chosen);
    const outgoing = uploads.length === 0 ? undefined : { text: String(values["text"]), files, percent: 0 };
    const scope = { character, thread };
    const sent: Sent = { scope, regen: name === "regen", accepted, taken: false, started: false, outgoing };
    this.#sent.set(rid, sent);
    this.#failures.delete(scopeKey(scope));
    this.#set(new Set([...this.#active, rid]));
    const over = new AbortController();
    if (outgoing !== undefined) void this.#upload(outgoing, uploads, over.signal).catch(() => {});
    try {
      const result = await finished;
      over.abort();
      if (result.outcome === "failed" && (sent.taken || (sent.regen && MODEL_FAILURES.has(result.error?.code)))) {
        const text = result.error?.message ?? "Response failed.";
        const carriesOn = name === "message" && values["text"] === "" && files.length === 0;
        this.#failures.set(scopeKey(scope), { text, again: name === "regen" || carriesOn ? { name, values } : { name: "regen", values: { stream: values["stream"] } } });
        this.failed(scope, text);
      }
      return result;
    } finally { this.#sent.delete(rid); this.#set(new Set([...this.#active].filter((item) => item !== rid))); }
  }
  async #upload(outgoing: Outgoing, uploads: readonly (Attachment & { upload: string })[], over: AbortSignal): Promise<void> {
    const total = Math.max(1, uploads.reduce((sum, { file }) => sum + file.size, 0));
    let before = 0;
    for (const { file, upload } of uploads) {
      over.throwIfAborted();
      const start = before;
      await this.sendFile(upload, file, over, (bytes) => {
        const percent = Math.floor((start + bytes) * 100 / total);
        if (percent === outgoing.percent) return;
        outgoing.percent = percent;
        this.#tell();
      });
      before += file.size;
    }
  }
  failure(scope: ConversationScope): string | undefined { return this.#failures.get(scopeKey(scope))?.text; }
  dismissFailure(scope: ConversationScope): void { if (this.#failures.delete(scopeKey(scope))) this.#set(new Set(this.#active)); }
  async tryAgain(scope: ConversationScope): Promise<void> {
    const again = this.#failures.get(scopeKey(scope))?.again;
    if (again !== undefined) await this.#reply(again.name, again.values, "Response");
  }
  async #reply(name: ReplyRequest, values: Record<string, unknown>, what: string): Promise<void> {
    const scope = this.connection.selection;
    const { outcome, error } = await this.submit(name, values);
    if (outcome === "completed" || this.failure(scope) !== undefined) return;
    throw new Error(error?.message ?? (outcome === "cancelled" ? `${what} stopped` : `${what} did not complete`));
  }
  activeIn(scope: ConversationScope): boolean { return [...this.#active].some((rid) => this.#within(rid, scope)); }
  outgoing(scope: ConversationScope): Outgoing | undefined { return [...this.#sent].find(([rid, sent]) => sent.outgoing !== undefined && this.#within(rid, scope))?.[1].outgoing; }
  awaitingStream(scope?: ConversationScope): string | undefined {
    return [...this.#active].find((rid) => {
      const sent = this.#sent.get(rid);
      return sent?.started === false && sent.outgoing === undefined && this.#within(rid, scope);
    });
  }
  regens(scope?: ConversationScope): readonly string[] { return [...this.#sent].filter(([rid, sent]) => sent.regen && this.#within(rid, scope)).map(([rid]) => rid); }
  pendingRegens(scope?: ConversationScope): readonly string[] { return this.regens(scope).filter((rid) => this.#sent.get(rid)?.started === false); }
  async regenerate(choice: RegenChoice = {}, stream = true): Promise<void> {
    const reason = choice.reason?.trim() ?? "";
    const tags = choice.tags ?? [];
    await this.#reply("regen", {
      stream,
      ...(choice.anotherTake === true ? { another_take: true } : {}),
      ...(reason === "" ? {} : { reason }),
      ...(tags.length === 0 ? {} : { tags: [...tags] }),
    }, "Regeneration");
  }
  async continueReply(stream: boolean): Promise<void> {
    await this.#reply("message", { text: "", stream, images: [] }, "Response");
  }
  cancel(): void {
    try { this.connection.cancel(); } catch { toasts.show("Could not stop response while reconnecting. Try again shortly.", "error"); }
  }
}
