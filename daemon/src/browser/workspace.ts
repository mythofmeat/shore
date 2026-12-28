import { oneAtATime } from "./refreshes.ts";
import { accumulateMetadata } from "./metadata.ts";
import type { ReminderView, CharacterThreads, ConversationPage, HaltState, OperationDescriptor, ProjectView, RunningWork, SegmentSummary, ThreadListing, ThreadUnread, ThreadView } from "../protocol/operations.ts";
import type { History, SendImage, ServerMessage } from "../protocol/server.ts";
import type { CharacterInfo, ContentBlock, Message, StreamMetadata } from "../protocol/types.ts";
import type { WebRequestList } from "../protocol/web.ts";
import { retainLiveImages, reconcileImages, type LiveImage } from "./media.ts";
import { MAX_LIVE_TEXT, MAX_LIVE_BLOCKS, MAX_LIVE_BLOCK_CHARS, recentText, recentItems, inspectionPreview } from "./live_limits.ts";
import { BrowserConnection, type ConnectionUpdate } from "./connection.ts";
import { OperationClient } from "./operations.ts";
import { changesState } from "../operations/policy.ts";
import { lastTurnIndex } from "./chat/transcript.ts";

const SECRET_ARGS: Readonly<Record<string, string>> = { config: "value", add_credential: "secret", update_credential: "secret", finish_sign_in: "code" };

type Interrupted = Extract<ConnectionUpdate, { kind: "uncertain" }>;
export type UncertainRequest = Interrupted & { phase: "checking" | "running" | "lost" };
const FAILED_IN_FLIGHT = "A request that was in flight when the connection dropped failed.";

export function inspectableRequest(request: Interrupted["request"]): Interrupted["request"] {
  const secret = request.type === "command" ? SECRET_ARGS[request.name] : undefined;
  if (request.type !== "command" || secret === undefined || typeof request.args !== "object" || request.args === null || Array.isArray(request.args)) return request;
  return { ...request, args: { ...request.args, ...(Object.hasOwn(request.args, secret) ? { [secret]: "<redacted>" } : {}) } };
}

export interface LiveRound { reasoning: string; text: string; tools: string[] }
export interface WrittenCall { id: string; name: string; text: string }
export interface LiveTurn { key: string; rid: string | null; text: string; reasoning: string; blocks: ContentBlock[]; written: WrittenCall[]; tools: string[]; round: LiveRound; final: boolean; msgId: string | null; after: string | undefined; metadata: StreamMetadata | null; previewLimited?: boolean; replaces?: string[] }
export const liveKey = (rid: string | null): string => JSON.stringify(rid);
export const liveTurn = (key: string, rid: string | null, after?: string): LiveTurn => ({ key, rid, after, text: "", reasoning: "", blocks: [], written: [], tools: [], round: { reasoning: "", text: "", tools: [] }, final: false, msgId: null, metadata: null });
export interface Activity { id: number; type: string; data: unknown; previewLimited: boolean }
export interface SegmentView { segment: SegmentSummary; handover: string | null; previous: SegmentSummary | null; next: SegmentSummary | null; messages: Message[]; before: number; hasEarlier: boolean; seenLive: string | null }
export const SEGMENT_PAGE_TURNS = 32;
export interface WorkspaceSnapshot {
  characters: CharacterInfo[]; threads: ThreadView[]; operations: OperationDescriptor[]; requests: OperationDescriptor[];
  messages: Message[]; metadata: Record<string, StreamMetadata>; streams: LiveTurn[]; media: LiveImage[]; mediaLimited: boolean; activity: Activity[];
  config: unknown; error: string; status: string; detail: string;
  character: string | null; thread: string | null; previousSegment: SegmentSummary | null; handover: string | null; segmentView: SegmentView | null; uncertain: UncertainRequest[];
  opening: OpeningTarget | null; spendingRequestsFinished: number;
  allThreads: CharacterThreads[]; halt: HaltState | null; projects: ProjectView[]; reminders: ReminderView[]; running: RunningWork[];
}

export interface OpeningTarget { character: string | null; thread: string | null }

export type LiveField = "messages" | "metadata" | "streams" | "media" | "mediaLimited" | "activity";
export type ChromeSnapshot = Omit<WorkspaceSnapshot, LiveField>;

export const EVENT_POLICIES = {
  hello: "navigation", history: "conversation", new_message: "conversation",
  stream_start: "stream", stream_chunk: "stream", stream_end: "stream",
  tool_input: "stream", tool_call: "stream", tool_result: "stream", send_image: "media",
  phase: "activity", command_output: "result", error: "warning",
  provider_warning: "warning", provider_fallback_warning: "warning",
  usage_warning: "warning", plan_limit_warning: "warning", config_warning: "warning", request_accepted: "completion", request_finished: "completion",
  ping: "connection", shutdown: "connection", threads_changed: "navigation", thread_unread: "navigation", halt_changed: "navigation", running_changed: "navigation",
  projects_changed: "navigation", reminders_changed: "navigation",
} satisfies Record<ServerMessage["type"], string>;

export function mergeHistory(previous: readonly Message[], history: History): Message[] | undefined {
  if (history.delta === undefined || history.delta === null) return history.messages;
  const index = history.delta.after === null ? -1 : previous.findLastIndex((message) => message.msg_id === history.delta?.after);
  if (history.delta.after !== null && index < 0) return undefined;
  return [...previous.slice(0, index + 1), ...retainImages(history.messages, previous)];
}

export function touchThread(threads: ThreadView[], character: string | null, message: Extract<ServerMessage, { type: "new_message" }>): ThreadView[] {
  const time = Date.parse(message.timestamp);
  if (message.character !== character || Number.isNaN(time)) return threads;
  const thread = message.thread ?? "main";
  return threads.map((item) => item.id === thread ? { ...item, last_active: new Date(time).toISOString() } : item);
}

export function applyThreadUnread(threads: ThreadView[], update: ThreadUnread): ThreadView[] {
  return threads.map((item) => {
    if (item.id !== update.thread) return item;
    return { ...item, unread: update.unread, ...(update.last_active === undefined ? {} : { last_active: update.last_active }) };
  });
}

function retainImages(messages: readonly Message[], previous: readonly Message[], live: readonly SendImage[] = []): Message[] {
  const images = new Map([...previous.flatMap((message) => message.images), ...live].filter((image) => image.data !== undefined && image.data !== null).map((image) => [image.path, image.data]));
  return messages.map((message) => ({ ...message, images: message.images.map((image) => {
    const data = image.data ?? images.get(image.path);
    return data === undefined || data === null ? image : { ...image, data };
  }) }));
}

function neighbours(page: ConversationPage, segment: SegmentSummary): Pick<SegmentView, "segment" | "handover" | "previous" | "next"> {
  return { segment, handover: page.handover, previous: page.previous_segment, next: page.next_segment };
}

export type FrameScheduler = (callback: () => void) => void;

export class Workspace {
  readonly actions: OperationClient;
  #listeners = new Set<() => void>();
  #frame: FrameScheduler;
  #framePending = false;
  #navigation: object = {};
  #opens = 0;
  #threadListing: object = {};
  #allListing: object = {};
  #haltListing: object = {};
  #runningListing: object = {};
  #projectListing: object = {};
  #reminderListing: object = {};
  #eventId = 0;
  #segmentEpoch: object = {};
  #loadingEarlier = false;
  #unread = new Map<string, ThreadUnread>();
  #state: WorkspaceSnapshot = { characters: [], threads: [], operations: [], requests: [], messages: [], metadata: {}, streams: [], media: [], mediaLimited: false, activity: [], config: {}, error: "", status: "idle", detail: "", character: null, thread: null, previousSegment: null, handover: null, segmentView: null, uncertain: [], opening: null, spendingRequestsFinished: 0, allThreads: [], halt: null, projects: [], reminders: [], running: [] };
  constructor(readonly connection: BrowserConnection, readonly listRequests: () => Promise<WebRequestList>, frame: FrameScheduler = (callback) => { callback(); }) {
    this.#frame = frame;
    this.actions = new OperationClient(connection);
    connection.subscribe((update) => this.#receive(update));
  }
  getSnapshot = (): WorkspaceSnapshot => this.#state;
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #patch(patch: Partial<WorkspaceSnapshot>, untilFrame = false): void {
    this.#state = { ...this.#state, ...patch };
    if (!untilFrame) { this.#notify(); return; }
    if (this.#framePending) return;
    this.#framePending = true;
    this.#frame(() => { if (this.#framePending) this.#notify(); });
  }
  #notify(): void {
    this.#framePending = false;
    for (const listener of this.#listeners) listener();
  }
  report(error: unknown): void { this.#patch({ error: error instanceof Error ? error.message : String(error) }); }
  dismissError(): void { this.#patch({ error: "" }); }
  acknowledge(rid: string): void { this.#patch({ uncertain: this.#state.uncertain.filter((item) => item.rid !== rid) }); }
  async openSegment(index: number): Promise<void> {
    const epoch = {};
    this.#segmentEpoch = epoch;
    const page = await this.actions.run("history_page", { segment: index, turns: SEGMENT_PAGE_TURNS });
    if (epoch !== this.#segmentEpoch || page.segment === null) return;
    this.#patch({ segmentView: { ...neighbours(page, page.segment), messages: page.messages, before: page.next_before, hasEarlier: page.has_more_before, seenLive: this.#state.messages.at(-1)?.msg_id ?? null } });
  }
  async openOlder(): Promise<void> {
    const view = this.#state.segmentView;
    const previous = view === null ? this.#state.previousSegment : view.previous;
    if (previous !== null) await this.openSegment(previous.index);
  }
  async openNewer(): Promise<void> {
    const next = this.#state.segmentView?.next ?? null;
    if (next === null) this.closeSegment();
    else await this.openSegment(next.index);
  }
  closeSegment(): void {
    this.#segmentEpoch = {};
    if (this.#state.segmentView !== null) this.#patch({ segmentView: null });
  }
  async loadEarlierInSegment(): Promise<void> {
    const view = this.#state.segmentView;
    if (view === null || this.#loadingEarlier || !view.hasEarlier) return;
    this.#loadingEarlier = true;
    const epoch = this.#segmentEpoch;
    try {
      const page = await this.actions.run("history_page", { segment: view.segment.index, before: view.before, turns: SEGMENT_PAGE_TURNS });
      const current = this.#state.segmentView;
      if (epoch !== this.#segmentEpoch || current === null) return;
      const ids = new Set(current.messages.map((message) => message.msg_id));
      this.#patch({ segmentView: { ...current, messages: [...page.messages.filter((message) => !ids.has(message.msg_id)), ...current.messages], before: page.next_before, hasEarlier: page.has_more_before } });
    } finally { this.#loadingEarlier = false; }
  }
  async #refreshSegmentNeighbours(): Promise<void> {
    const view = this.#state.segmentView;
    if (view === null) return;
    const epoch = this.#segmentEpoch;
    try {
      const page = await this.actions.run("history_page", { segment: view.segment.index, count: 0 });
      const current = this.#state.segmentView;
      if (epoch === this.#segmentEpoch && current !== null && page.segment !== null) this.#patch({ segmentView: { ...current, ...neighbours(page, page.segment) } });
    } catch (error) { this.report(error); }
  }
  #couldSpend(rid: string): boolean {
    const name = this.actions.pendingOperation(rid);
    return name === undefined || this.#state.operations.some((operation) => operation.name === name && operation.effects.includes("provider_call"));
  }
  #activity(type: string, data: unknown): void {
    const preview = inspectionPreview(data);
    this.#patch({ activity: [...this.#state.activity.slice(-99), { id: ++this.#eventId, type, data: preview, previewLimited: preview !== data }] });
  }
  async #settleInterrupted(): Promise<void> {
    if (this.#state.uncertain.length === 0) return;
    const generation = this.connection.generation;
    const listing = await this.listRequests().catch(() => undefined);
    if (generation === this.connection.generation) this.#patch({ uncertain: this.#state.uncertain.flatMap((item) => this.#settled(item, listing)) });
  }
  #settled(item: UncertainRequest, listing: WebRequestList | undefined): UncertainRequest[] {
    const record = listing?.requests.find((request) => request.rid === item.rid);
    if (record?.phase === "failed") this.report(record.error?.message ?? FAILED_IN_FLIGHT);
    if (record?.phase === "uncertain") return [{ ...item, phase: "lost" }];
    if (listing === undefined) return [{ ...item, phase: item.phase === "lost" ? "lost" : "running" }];
    return record?.phase === "running" ? [{ ...item, phase: "running" }] : [];
  }
  #couldChange(request: Interrupted["request"]): boolean {
    const command = request.type === "command" ? request : undefined;
    const operation = this.#state.operations.find((item) => item.name === command?.name);
    return operation === undefined || changesState(operation, { ...(command?.args as Record<string, unknown>) });
  }
  readonly #threadsChanged = oneAtATime(() => this.refreshThreads());
  readonly #allThreadsChanged = oneAtATime(() => this.#refreshAllThreads());
  readonly #projectsChanged = oneAtATime(() => this.refreshProjects());
  readonly #remindersChanged = oneAtATime(() => this.refreshReminders());
  async refreshNavigation(): Promise<void> {
    const generation = {};
    this.#navigation = generation;
    await Promise.all([this.refreshThreads(), this.refreshProjects(), this.refreshReminders(), this.#refreshCatalogues(generation), this.#refreshAllThreads()]);
  }
  async #refreshHalt(): Promise<void> {
    const generation = {};
    this.#haltListing = generation;
    try {
      const halt = await this.actions.run("halt", {});
      if (generation === this.#haltListing) this.#patch({ halt });
    } catch (error) { if (generation === this.#haltListing && this.connection.status === "ready") this.report(error); }
  }
  async #refreshRunning(): Promise<void> {
    const generation = {};
    this.#runningListing = generation;
    try {
      const { work } = await this.actions.run("running", {});
      if (generation === this.#runningListing) this.#patch({ running: work });
    } catch (error) { if (generation === this.#runningListing && this.connection.status === "ready") this.report(error); }
  }
  async setHalted(on: boolean): Promise<void> {
    this.#patch({ halt: await this.actions.run("halt", { on }) });
  }
  async #refreshAllThreads(): Promise<void> {
    const generation = {};
    this.#allListing = generation;
    const known = new Set(this.#unread.values());
    try {
      const all = await this.actions.run("all_threads", {});
      if (generation !== this.#allListing) return;
      this.#patch({ allThreads: all.characters.map((each) => ({ ...each, threads: this.#laterUnread(each.character, each.threads, known) })) });
    } catch (error) { if (generation === this.#allListing && this.connection.status === "ready") this.report(error); }
  }
  async #refreshCatalogues(generation: object): Promise<void> {
    try {
      const [catalogue, characters] = await Promise.all([this.actions.run("discover_operations", {}), this.actions.run("list_characters", {})]);
      if (generation === this.#navigation) this.#patch({ operations: catalogue.operations, requests: catalogue.requests, characters: characters.characters });
    } catch (error) { if (generation === this.#navigation && this.connection.status === "ready") this.report(error); }
  }
  async refreshProjects(): Promise<void> {
    const generation = {};
    this.#projectListing = generation;
    try {
      const listing = this.#state.character === null ? undefined : await this.actions.run("list_projects", {});
      if (generation === this.#projectListing) this.#patch({ projects: listing?.projects ?? [] });
    } catch (error) { if (generation === this.#projectListing && this.connection.status === "ready") this.report(error); }
  }
  async refreshReminders(): Promise<void> {
    const generation = {};
    this.#reminderListing = generation;
    try {
      const listing = this.#state.character === null ? undefined : await this.actions.run("list_reminders", {});
      if (generation === this.#reminderListing) this.#patch({ reminders: listing?.reminders ?? [] });
    } catch (error) { if (generation === this.#reminderListing && this.connection.status === "ready") this.report(error); }
  }
  async refreshThreads(): Promise<void> {
    const generation = {};
    this.#threadListing = generation;
    const known = new Set(this.#unread.values());
    try {
      if (this.#state.character === null) { this.#patch({ threads: [] }); return; }
      const listing = await this.actions.run("list_threads", {});
      if (generation !== this.#threadListing) return;
      this.#applyListing(listing, known);
    } catch (error) { if (generation === this.#threadListing && this.connection.status === "ready") this.report(error); }
  }
  #applyListing(listing: ThreadListing, known: ReadonlySet<ThreadUnread>): void {
    this.#patch({ threads: this.#laterUnread(listing.character, listing.threads, known) });
  }
  applyThreadListing(listing: ThreadListing): void {
    this.#threadListing = {};
    this.#applyListing(listing, new Set(this.#unread.values()));
  }
  noteProjects(projects: ProjectView[]): void {
    this.#projectListing = {};
    this.#patch({ projects });
  }
  noteThreads(threads: ThreadView[]): void {
    this.#patch({ threads });
  }
  async openThread(name: string): Promise<void> {
    await this.#open({ character: this.#state.character, thread: name }, async () => { await this.actions.run("switch_thread", { name, resync: true }); });
  }
  async openThreadIn(character: string, thread: string): Promise<void> {
    const headedFor = this.#state.opening ?? { character: this.#state.character, thread: this.#state.thread ?? "main" };
    if (character === headedFor.character && thread === headedFor.thread) return;
    if (character === this.#state.character && character === headedFor.character) { await this.openThread(thread); return; }
    await this.#open({ character, thread }, async () => { await this.actions.run("switch_character", { name: character, thread }); });
  }
  async openCharacter(name: string): Promise<void> {
    await this.#open({ character: name, thread: null }, async () => { await this.actions.run("switch_character", { name }); });
  }
  async #open(target: OpeningTarget, work: () => Promise<void>): Promise<void> {
    this.#opens += 1;
    this.#patch({ opening: target });
    try { await work(); } finally {
      this.#opens -= 1;
      if (this.#state.opening === target) this.#patch({ opening: null });
    }
  }
  noteActiveModel(model: string | null): void {
    const config = this.#state.config;
    this.#patch({ config: { ...(typeof config === "object" && config !== null ? config : {}), active_model: model } });
  }
  #laterUnread(character: string, threads: ThreadView[], known: ReadonlySet<ThreadUnread>): ThreadView[] {
    let merged = threads;
    for (const update of this.#unread.values()) if (update.character === character && !known.has(update)) merged = applyThreadUnread(merged, update);
    return merged;
  }
  #stream(message: Extract<ServerMessage, { type: "stream_start" | "stream_chunk" | "stream_end" | "tool_input" | "tool_call" | "tool_result" }>): void {
    const manual = this.actions.pendingOperation(message.rid) === "run_tool";
    const key = liveKey(message.rid ?? null);
    const current: LiveTurn = this.#state.streams.find((stream) => stream.key === key) ?? liveTurn(key, message.rid ?? null, this.#state.messages[lastTurnIndex(this.#state.messages)]?.msg_id);
    const next = { ...current };
    let media = this.#state.media;
    let mediaLimited = this.#state.mediaLimited;
    switch (message.type) {
      case "stream_start":
        next.final = false;
        if (message.regen) next.replaces = message.replaces ?? [];
        break;
      case "stream_chunk": {
        next.written = [];
        if (message.content_type === "thinking") next.reasoning += message.text;
        else next.text += message.text;
        const round = next.round.tools.length > 0 ? { reasoning: "", text: "", tools: [] } : next.round;
        next.round = message.content_type === "thinking" ? { ...round, reasoning: round.reasoning + message.text } : { ...round, text: round.text + message.text };
        break;
      }
      case "stream_end":
        next.text = message.content;
        next.final = message.is_final;
        next.written = [];
        next.msgId = message.msg_id ?? null;
        next.metadata = accumulateMetadata(next.metadata, message.metadata);
        next.blocks = message.terminal_content_blocks ?? next.blocks;
        break;
      case "tool_input": {
        const known = next.written.find((call) => call.id === message.tool_id);
        next.written = known === undefined
          ? [...next.written, { id: message.tool_id, name: message.tool_name, text: message.text }]
          : next.written.map((call) => call === known ? { ...call, text: call.text + message.text } : call);
        break;
      }
      case "tool_call":
        next.written = next.written.filter((call) => call.id !== message.tool_id);
        next.blocks = [...next.blocks, { type: "tool_use", id: message.tool_id, name: message.tool_name, input: message.input }];
        next.tools = [...next.tools, message.tool_id];
        next.round = { ...next.round, tools: [...next.round.tools, message.tool_id] };
        break;
      case "tool_result":
        next.blocks = [...next.blocks, { type: "tool_result", tool_use_id: message.tool_id, content: message.output, is_error: message.is_error }];
        for (const image of message.images ?? []) {
          const original = media.find((item) => item.path === image.path);
          const sameRequest = (original?.rid ?? null) === (message.rid ?? null);
          const kept = sameRequest && typeof original?.data === "string" ? original : image;
          const retained = retainLiveImages([...media.filter((item) => item.path !== image.path), { ...image, ...(manual ? { manual: true } : {}), rid: message.rid ?? null, toolId: message.tool_id, previewData: image.data, ...(image.digest === undefined ? {} : { previewDigest: image.digest }), ...(sameRequest && original?.toolId === message.tool_id && original.messageId !== undefined ? { messageId: original.messageId } : {}), ...(kept.digest === undefined ? {} : { digest: kept.digest }), data: kept.data ?? null }]);
          media = retained.items;
          mediaLimited ||= retained.limited;
        }
        break;
    }
    const text = recentText(next.text, MAX_LIVE_TEXT);
    const reasoning = recentText(next.reasoning, MAX_LIVE_TEXT);
    next.previewLimited ||= text !== next.text || reasoning !== next.reasoning;
    next.text = text;
    next.reasoning = reasoning;
    next.round = { ...next.round, text: recentText(next.round.text, MAX_LIVE_TEXT), reasoning: recentText(next.round.reasoning, MAX_LIVE_TEXT) };
    if (next.blocks !== current.blocks) {
      const retained = recentItems(next.blocks, MAX_LIVE_BLOCKS, MAX_LIVE_BLOCK_CHARS, (block) => JSON.stringify(block).length);
      next.blocks = retained.items;
      next.previewLimited ||= retained.limited;
    }
    const metadata = message.type === "stream_end" && message.is_final && next.msgId !== null && next.metadata !== null
      ? Object.fromEntries([...Object.entries(this.#state.metadata).filter(([id]) => id !== next.msgId), [next.msgId, next.metadata] as const].slice(-256)) : this.#state.metadata;
    this.#patch({ metadata, media, mediaLimited, streams: manual ? this.#state.streams : [...this.#state.streams.filter((stream) => stream.key !== key), next].slice(-32) }, message.type === "stream_chunk" || message.type === "tool_input");
  }
  #receive(update: ConnectionUpdate): void {
    if (update.kind === "status") {
      if (update.status !== "ready") { this.#navigation = {}; this.#threadListing = {}; this.#allListing = {}; this.#haltListing = {}; this.#runningListing = {}; this.#projectListing = {}; this.#reminderListing = {}; }
      if (update.status === "signed_out") this.#segmentEpoch = {};
      this.#patch({ status: update.status, detail: update.detail, streams: update.status === "ready" ? this.#state.streams : [], running: update.status === "ready" ? this.#state.running : [], ...(update.status === "signed_out" ? { error: "", messages: [], metadata: {}, config: {}, media: [], mediaLimited: false, activity: [], operations: [], requests: [], threads: [], characters: [], uncertain: [], previousSegment: null, handover: null, segmentView: null, opening: null, allThreads: [], halt: null, projects: [], reminders: [] } : {}) });
      if (update.status === "ready") { void this.refreshNavigation(); void this.#refreshHalt(); void this.#refreshRunning(); }
      if (update.status === "ready" || update.status === "error" || update.status === "reload_required") void this.#settleInterrupted();
      return;
    }
    if (update.kind === "future") this.#activity(`Future event: ${update.message.type}`, update.message);
    else if (update.kind === "uncertain") this.#patch({
      uncertain: this.#couldChange(update.request) ? [...this.#state.uncertain, { ...update, request: inspectableRequest(update.request), phase: "checking" }] : this.#state.uncertain,
      media: this.#state.media.filter((image) => image.rid !== update.rid || image.manual === true),
    });
    else this.#message(update.message);
  }
  #message(message: ServerMessage): void {
    switch (message.type) {
      case "hello": this.#patch({ characters: message.characters }); return;
      case "history": {
        const messages = mergeHistory(this.#state.messages, message);
        if (messages === undefined) { this.connection.reconnect(); return; }
        const character = message.selected_character ?? null;
        const thread = message.selected_thread ?? null;
        const changed = character !== this.#state.character || thread !== this.#state.thread;
        const historyOnly = message.config !== null && typeof message.config === "object" && !Array.isArray(message.config) && Object.keys(message.config).length === 0;
        const full = message.delta === undefined || message.delta === null;
        const previousSegment = full ? message.previous_segment ?? null : this.#state.previousSegment;
        const handover = full ? message.handover ?? null : this.#state.handover;
        const moved = previousSegment?.index !== this.#state.previousSegment?.index;
        if (changed) this.#segmentEpoch = {};
        const sameCharacter = character === this.#state.character;
        const target = this.#state.opening;
        const reached = target !== null && this.#opens === 1 && target.character === character && (target.thread === null || target.thread === thread);
        this.#patch({ opening: reached ? null : target, messages: changed ? messages : retainImages(messages, this.#state.messages, this.#state.media), media: changed ? [] : reconcileImages(this.#state.media, messages, this.#state.messages), previousSegment, handover, segmentView: changed ? null : this.#state.segmentView,
          character, thread, mediaLimited: changed ? false : this.#state.mediaLimited, metadata: changed ? {} : Object.fromEntries(Object.entries(this.#state.metadata).filter(([id]) => messages.some((item) => item.msg_id === id))), config: !changed && historyOnly ? this.#state.config : message.config, activity: changed ? this.#state.activity.filter((item) => item.type !== "phase") : this.#state.activity, streams: changed ? [] : this.#state.streams.filter((stream) => !stream.final || !messages.some((item) => item.msg_id === stream.msgId)) });
        if (changed && this.connection.status === "ready") void (sameCharacter ? this.refreshThreads() : this.refreshNavigation());
        if (!changed && moved) void this.#refreshSegmentNeighbours();
        return;
      }
      case "new_message": {
        const exists = this.#state.messages.some((item) => item.msg_id === message.msg_id);
        if (exists) return;
        const messages = [...this.#state.messages, message];
        this.#patch({ messages: retainImages(messages, this.#state.messages, this.#state.media), media: reconcileImages(this.#state.media, messages, this.#state.messages), threads: touchThread(this.#state.threads, this.#state.character, message) }); return;
      }
      case "stream_start": case "stream_chunk": case "stream_end": case "tool_input": case "tool_call": case "tool_result":
        this.#stream(message);
        if (message.type !== "stream_chunk" && message.type !== "tool_input") this.#activity(message.type, message);
        return;
      case "error": if (!this.connection.awaits(message.rid)) this.report(message.message); this.#activity(message.type, message); return;
      case "request_finished":
        if (message.outcome !== "completed" || this.actions.pendingOperation(message.rid) === "run_tool") this.#patch({ streams: this.#state.streams.filter((stream) => stream.rid !== message.rid) });
        if (this.#state.uncertain.some((item) => item.rid === message.rid)) {
          this.acknowledge(message.rid);
          if (message.outcome === "failed") this.report(message.error?.message ?? FAILED_IN_FLIGHT);
        }
        if (this.#couldSpend(message.rid)) this.#patch({ spendingRequestsFinished: this.#state.spendingRequestsFinished + 1 });
        this.#activity(message.type, message); return;
      case "send_image": {
        const previous = this.#state.media.find((image) => image.path === message.path);
        const sameRequest = (previous?.rid ?? null) === (message.rid ?? null);
        const retained = retainLiveImages([...this.#state.media.filter((image) => image.path !== message.path), { ...(sameRequest ? previous : {}), ...message, ...(this.actions.pendingOperation(message.rid) === "run_tool" ? { manual: true } : {}), data: message.data ?? (sameRequest ? previous?.data : null) ?? null }]);
        this.#patch({ media: retained.items, mediaLimited: this.#state.mediaLimited || retained.limited });
        this.#activity(message.type, message); return;
      }
      case "phase": case "command_output": case "provider_warning": case "request_accepted":
      case "provider_fallback_warning": case "usage_warning": case "plan_limit_warning": case "config_warning": case "shutdown":
        this.#activity(message.type, message); break;
      case "threads_changed":
        if (this.connection.status === "ready") void (message.character === this.#state.character ? this.#threadsChanged() : this.#allThreadsChanged());
        this.#activity(message.type, message); break;
      case "projects_changed":
        if (this.connection.status === "ready" && message.character === this.#state.character) void this.#projectsChanged();
        this.#activity(message.type, message); break;
      case "reminders_changed":
        if (this.connection.status === "ready" && message.character === this.#state.character) void this.#remindersChanged();
        this.#activity(message.type, message); break;
      case "halt_changed":
        this.#haltListing = {};
        this.#patch({ halt: message.since === undefined ? { halted: message.halted } : { halted: message.halted, since: message.since } });
        this.#activity(message.type, message); break;
      case "running_changed":
        this.#runningListing = {};
        this.#patch({ running: message.work });
        this.#activity(message.type, message); break;
      case "thread_unread":
        this.#unread.set(JSON.stringify([message.character, message.thread]), message);
        this.#patch({
          allThreads: this.#state.allThreads.map((each) => each.character === message.character ? { ...each, threads: applyThreadUnread(each.threads, message) } : each),
          ...(message.character === this.#state.character ? { threads: applyThreadUnread(this.#state.threads, message) } : {}),
        });
        this.#activity(message.type, message); break;
      case "ping": break;
    }
  }
}
