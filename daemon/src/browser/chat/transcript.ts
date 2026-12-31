import type { CompactionReport, MessageCopy, SegmentSummary } from "../../protocol/operations.ts";
import type { ContentBlock, ImageSource, Message, ToolResultContent } from "../../protocol/types.ts";
import { isInstruction, lastReply } from "../../engine/last_reply.ts";
import { isWholeJson, partialJson } from "../../util/partial_json.ts";
import type { WrittenCall } from "../workspace.ts";
import type { Outgoing } from "./requests.ts";

export type TranscriptItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: Message; index: number; last: boolean };

function dayKey(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth())}-${String(date.getDate())}`;
}

export function dayLabel(date: Date, now: Date): string {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysBefore = (count: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - count).getTime();
  if (day === daysBefore(0)) return "Today";
  if (day === daysBefore(1)) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: day > daysBefore(7) ? "long" : undefined, month: "long", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

export function timeLabel(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function segmentName(segment: Pick<SegmentSummary, "index" | "label">): string {
  return segment.label === null ? `Segment ${String(segment.index)}` : `Segment ${String(segment.index)} · ${segment.label}`;
}

function segmentDay(value: string | null, now: Date): string {
  if (value === null) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

export function turnCount(count: number): string {
  return `${String(count)} ${count === 1 ? "turn" : "turns"}`;
}

export function segmentDetail(segment: SegmentSummary, now = new Date()): string {
  const first = segmentDay(segment.first_message_at, now);
  const last = segmentDay(segment.last_message_at, now);
  const dates = first === last || last === "" ? first : first === "" ? last : `${first} – ${last}`;
  return [turnCount(segment.turn_count), ...(dates === "" ? [] : [dates]), ...(segment.excluded ? ["excluded from search"] : [])].join(" · ");
}

const CHAT_LOG_ENTRY = /^(?:\u25B6 )?\d{4}-\d{2}-\d{2} [A-Za-z]{3} \d{2}:\d{2} {2}/;

export function isChatLogTool(name: string): boolean {
  return name === "chat_logs" || name === "search_chat_logs" || name === "read_chat_logs";
}

export function chatLogMessageId(line: string): string | undefined {
  if (!CHAT_LOG_ENTRY.test(line)) return undefined;
  const id = line.slice(line.lastIndexOf("  ") + 2).split(" ")[0];
  return id === undefined || id === "" ? undefined : id;
}

export function messageCopyLabel(copy: MessageCopy): string {
  if (copy.segment === null) return `${copy.thread}, not compacted`;
  return `${copy.thread} segment ${String(copy.segment)}${copy.excluded ? ", excluded" : ""}`;
}

export function lastTurnIndex(messages: readonly Message[]): number {
  return messages.findLastIndex((message) => message.role !== "system");
}

export function landed(sent: Outgoing, messages: readonly Message[]): boolean {
  const before = messages.findIndex((message) => message.msg_id === sent.after);
  return messages.slice(before + 1).some((message) => message.role === "user" && message.content === sent.text);
}

export function transcriptItems(messages: readonly Message[], now = new Date()): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const lastTurn = lastTurnIndex(messages);
  const last = messages.findLastIndex((message) => !isInstruction(message));
  let previousDay = "";
  messages.forEach((message, index) => {
    const date = new Date(message.timestamp);
    if (!Number.isNaN(date.getTime())) {
      const key = dayKey(date);
      if (key !== previousDay) { items.push({ kind: "day", key: `day:${key}:${message.msg_id}`, label: dayLabel(date, now) }); previousDay = key; }
    }
    items.push({ kind: "message", key: message.msg_id, message, index, last: index === (message.role === "system" ? last : lastTurn) });
  });
  return items;
}

export type BlockView =
  | { kind: "text"; key: string; text: string }
  | { kind: "thinking"; key: string; text: string; redacted: boolean }
  | { kind: "tool"; key: string; id: string; name: string; input: unknown; output: string | null; error: boolean; images: string[]; writing?: boolean }
  | { kind: "image"; key: string; source: string };

function toolResultText(content: ToolResultContent): string {
  if (typeof content === "string") return content;
  return content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
}

function inlineSource(source: ImageSource): string {
  return source.url ?? `data:${source.media_type};base64,${source.data}`;
}

function toolResultImages(content: ToolResultContent): string[] {
  if (typeof content === "string") return [];
  return content.flatMap((block) => block.type === "image" ? [inlineSource(block.source)] : []);
}

export function blockViews(blocks: readonly ContentBlock[], writing?: string): BlockView[] {
  const views: BlockView[] = [];
  const tools = new Map<string, Extract<BlockView, { kind: "tool" }>>();
  blocks.forEach((block, index) => {
    const key = String(index);
    switch (block.type) {
      case "text": if (block.text.trim() !== "") views.push({ kind: "text", key, text: block.text }); break;
      case "thinking": if (block.thinking.trim() !== "") views.push({ kind: "thinking", key, text: block.thinking, redacted: false }); break;
      case "redacted_thinking": views.push({ kind: "thinking", key, text: "", redacted: true }); break;
      case "image": views.push({ kind: "image", key, source: inlineSource(block.source) }); break;
      case "tool_use": {
        const view = { kind: "tool" as const, key: `tool:${block.id}`, id: block.id, name: block.name, input: block.input, output: null, error: false, images: [], ...(block.id === writing ? { writing: true } : {}) };
        tools.set(block.id, view); views.push(view); break;
      }
      case "tool_result": {
        const view = tools.get(block.tool_use_id);
        const output = toolResultText(block.content);
        const images = toolResultImages(block.content);
        if (view === undefined) views.push({ kind: "tool", key, id: block.tool_use_id, name: "tool", input: null, output, error: block.is_error === true, images });
        else { view.output = output; view.error = block.is_error === true; view.images = images; }
        break;
      }
      case "media": break;
    }
  });
  return views;
}

export type StepView = Extract<BlockView, { kind: "thinking" | "tool" }>;
export type BodyItem = Exclude<BlockView, StepView> | { kind: "activity"; key: string; steps: StepView[] };

export function bodyItems(views: readonly BlockView[]): BodyItem[] {
  const items: BodyItem[] = [];
  for (const view of views) {
    const last = items.at(-1);
    if (view.kind !== "thinking" && view.kind !== "tool") items.push(view);
    else if (last?.kind === "activity") last.steps.push(view);
    else items.push({ kind: "activity", key: `activity:${view.key}`, steps: [view] });
  }
  return items;
}

export function activityHeadline(steps: readonly StepView[], live: boolean): { label: string; detail: string } {
  const latest = steps.at(-1);
  if (live && latest?.kind === "thinking") return { label: "Thinking…", detail: "" };
  if (live && latest?.kind === "tool" && latest.output === null) return { label: latest.name, detail: toolSummary(latest.input) };
  const names = [...new Set(steps.flatMap((step) => step.kind === "tool" ? [step.name] : []))];
  const calls = steps.filter((step) => step.kind === "tool").length;
  const count = `${String(calls)} tool${calls === 1 ? "" : "s"}`;
  const label = calls === 0 ? "Reasoning" : steps.some((step) => step.kind === "thinking") ? `Reasoned and used ${count}` : `Used ${count}`;
  const detail = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${String(names.length - 3)} more` : names.join(", ");
  return { label, detail };
}

export interface LiveReply { reasoning: string; text: string; blocks: readonly ContentBlock[]; written: readonly WrittenCall[]; tools: readonly string[]; round: { reasoning: string; text: string; tools: readonly string[] } }

const toolUseIds = (blocks: readonly ContentBlock[]): string[] => blocks.flatMap((block) => block.type === "tool_use" ? [block.id] : []);

export function savedPart(messages: readonly Message[], stream: Pick<LiveReply, "tools">): Message | undefined {
  const last = messages.at(-1);
  if (last === undefined) return undefined;
  const shared = toolUseIds(last.content_blocks).some((id) => stream.tools.includes(id));
  const awaitingTools = stream.tools.length === 0 && last.content_blocks.at(-1)?.type === "tool_use";
  return shared || awaitingTools ? last : undefined;
}

export function replyBlocks(stream: LiveReply, saved: Message | undefined): ContentBlock[] {
  const blocks = saved?.content_blocks ?? [];
  const ids = toolUseIds(blocks);
  const answered = new Set(blocks.flatMap((block) => block.type === "tool_result" ? [block.tool_use_id] : []));
  const tools = stream.blocks.filter((block) => block.type === "tool_use" ? !ids.includes(block.id) : block.type === "tool_result" && !answered.has(block.tool_use_id));
  const latest = ids.at(-1);
  const roundSaved = latest !== undefined && (stream.round.tools.includes(latest) || !stream.tools.includes(latest));
  const unsaved = saved === undefined ? stream : roundSaved ? { reasoning: "", text: "" } : stream.round;
  return [
    ...blocks,
    ...(unsaved.reasoning === "" ? [] : [{ type: "thinking" as const, thinking: unsaved.reasoning }]),
    ...(unsaved.text === "" ? [] : [{ type: "text" as const, text: unsaved.text }]),
    ...tools,
    ...stream.written.flatMap((call) => ids.includes(call.id) ? [] : [{ type: "tool_use" as const, id: call.id, name: call.name, input: call.text === "" ? {} : partialJson(call.text) }]),
  ];
}

export function beingWritten(stream: Pick<LiveReply, "written">): string | undefined {
  const latest = stream.written.at(-1);
  return latest === undefined || isWholeJson(latest.text) ? undefined : latest.id;
}

export function cutOffText(input: unknown): string {
  const values = typeof input === "object" && input !== null ? Object.values(input) : [];
  return values.length === 1 && typeof values[0] === "string" ? values[0] : formatToolInput(input);
}

function scalar(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

export function toolSummary(input: unknown): string {
  if (input === null || input === undefined) return "";
  if (typeof input !== "object") return scalar(input) ?? "";
  const values = Object.values(input as Record<string, unknown>);
  const first = values.find((value): value is string => typeof value === "string" && value.trim() !== "") ?? values.find((value): value is number => typeof value === "number");
  return first === undefined ? "" : String(first).split("\n")[0] ?? "";
}

export function formatToolInput(input: unknown): string {
  if (input === null || input === undefined) return "";
  if (typeof input !== "object") return scalar(input) ?? "";
  const entries = Object.entries(input as Record<string, unknown>);
  return entries.map(([key, value]) => `${key}: ${scalar(value) ?? JSON.stringify(value, null, 2)}`).join("\n");
}

export interface SwipeState { position: number; count: number; canPrevious: boolean; atLast: boolean }

export function swipeState(message: Pick<Message, "alt_index" | "alt_count">): SwipeState {
  const count = Math.max(1, message.alt_count ?? 1);
  const position = Math.min(count, Math.max(1, (message.alt_index ?? count) + 1));
  return { position, count, canPrevious: position > 1, atLast: position >= count };
}

export interface StreamReply { msgId: string | null; after?: string | undefined }

const awaitsTools = (message: Message): boolean => {
  const last = message.content_blocks.at(-1)?.type;
  return last === "tool_use" || last === "tool_result";
};

function savedReply(stream: StreamReply, messages: readonly Message[]): Message | undefined {
  const newest = messages[lastTurnIndex(messages)];
  return messages.find((message) => message.msg_id === stream.msgId) ?? (newest?.role === "assistant" && newest.msg_id !== stream.after && !awaitsTools(newest) ? newest : undefined);
}

export function replySaved(stream: StreamReply, messages: readonly Message[]): boolean {
  return savedReply(stream, messages) !== undefined;
}

export function replyKeys(known: ReadonlyMap<string, string>, streams: readonly (StreamReply & { key: string })[], messages: readonly Message[]): ReadonlyMap<string, string> {
  const placed = new Map([...known].map(([id, key]) => [key, id]));
  return new Map([...known, ...streams.flatMap((stream): [string, string][] => {
    const id = savedReply(stream, messages)?.msg_id;
    return id === undefined || (placed.get(stream.key) ?? id) !== id ? [] : [[id, stream.key]];
  })]);
}

export function visibleStreams<T extends StreamReply & { final: boolean; rid: string | null }>(streams: readonly T[], messages: readonly Message[], active: ReadonlySet<string>): T[] {
  return streams.filter((stream) => !replySaved(stream, messages) && (!stream.final || (stream.rid !== null && active.has(stream.rid))));
}

export function optimisticRegenReplaces(messages: readonly Message[]): string[] {
  const { reply, later } = lastReply(messages);
  return [...reply, ...later].map((message) => message.msg_id);
}

export function awaitsReply(messages: readonly Message[]): boolean {
  const { start, reply } = lastReply(messages);
  return start > 0 && reply.length === 0 && messages[start - 1]?.origin !== "autonomous";
}

export function regenReplaces(messages: readonly Message[], visible: readonly { replaces?: readonly string[] }[], pendingRegen: boolean): string[] {
  const listed = visible.flatMap((stream) => stream.replaces ?? []);
  return [...new Set(pendingRegen ? [...listed, ...optimisticRegenReplaces(messages)] : listed)];
}

export function compactionSummary(report: CompactionReport): string {
  const kept = report.kept_unread === true ? "the unread reply" : report.retained_turns === 0 ? "none" : `the last ${String(report.retained_turns)}`;
  return `Compacted ${turnCount(report.compacted_turns)}, keeping ${kept}.${report.handover === undefined ? "" : " Handover added at the top of the thread."}`;
}
