import type { ConversationPage, RecentMessages, SegmentSummary } from "../protocol/operations.ts";
import type { NewMessage } from "../protocol/server.ts";
import type { ContentBlock, ImageRef, Message, UnfinishedCall } from "../protocol/types.ts";
import { channelRule, GUTTER, painted, primaryToolArg, processBody, ruled, RULE, sigilHeader, SIGIL, speakerTone, textLines, thinkingLine, type Screen } from "./drawing.ts";
import { pictures } from "./pictures.ts";
import { reflowReasoning } from "./reasoning.ts";
import type { Env, Tone } from "./terminal.ts";
import { formatToolInput, formatToolOutput, MAX_TOOL_INPUT } from "./tool_display.ts";

export interface LogFilter {
  readonly reasoning: boolean;
  readonly tools: boolean;
}

type LogParts = Pick<LogFilter, "reasoning" | "tools">;

type Shown = Pick<Message, "role" | "content" | "content_blocks" | "images" | "timestamp" | "failed" | "cut_off"> & { readonly thread?: string };
type Rendered = Extract<ContentBlock, { type: "text" | "thinking" | "tool_use" | "tool_result" }>;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;
const DOT = "·";

const two = (value: number): string => String(value).padStart(2, "0");

export function parseTimestamp(text: string): Date | undefined {
  return RFC3339.test(text) ? new Date(text) : undefined;
}

export function clock(date: Date): string {
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

function dayOf(date: Date): string {
  return date.toDateString();
}

function monthDay(date: Date, day: string): string {
  return `${MONTHS[date.getMonth()] ?? ""} ${day}`;
}

export function formatTime(date: Date, previousDay: string | undefined): string {
  if (previousDay === undefined || previousDay === dayOf(date)) return clock(date);
  return `${monthDay(date, two(date.getDate()))} ${DOT} ${clock(date)}`;
}

function dated(date: Date, now: Date): string {
  const day = monthDay(date, String(date.getDate()));
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${String(date.getFullYear())}`;
}

export function span(first: Date, last: Date, now: Date): string {
  const start = `${dated(first, now)} ${clock(first)}`;
  if (dayOf(first) === dayOf(last)) return clock(first) === clock(last) ? start : `${start} – ${clock(last)}`;
  return `${start} – ${dated(last, now)} ${clock(last)}`;
}

export function turns(count: number): string {
  return count === 1 ? "1 turn" : `${String(count)} turns`;
}

export function segmentName(segment: Pick<SegmentSummary, "index" | "label">): string {
  return segment.label === null ? `segment ${String(segment.index)}` : `segment ${String(segment.index)} "${segment.label}"`;
}

function segmentDates(segment: SegmentSummary, now: Date): string[] {
  const day = (value: string | null): string[] => {
    const date = parseTimestamp(value ?? "");
    if (date === undefined) return [];
    const shown = monthDay(date, String(date.getDate()));
    return [date.getFullYear() === now.getFullYear() ? shown : `${shown} ${String(date.getFullYear())}`];
  };
  const days = [...new Set([...day(segment.first_message_at), ...day(segment.last_message_at)])];
  return days.length === 0 ? [] : [days.join(" – ")];
}

export function segmentDetail(segment: SegmentSummary, now: Date): string {
  return [segmentName(segment), ...segmentDates(segment, now), turns(segment.turn_count), ...(segment.excluded ? ["excluded from search"] : [])].join(` ${DOT} `);
}

function isToolResults(message: Pick<Message, "role" | "content_blocks">): boolean {
  return message.role === "user" && message.content_blocks.length > 0 && message.content_blocks.every((block) => block.type === "tool_result");
}

export interface SegmentFrame {
  readonly title: string;
  readonly older: string | undefined;
  readonly newer: string | undefined;
  readonly empty: string;
  readonly opening: string | undefined;
  readonly closing: string | undefined;
}

function since(message: Shown | undefined): string[] {
  const first = parseTimestamp(message?.timestamp ?? "");
  return first === undefined ? [] : [`since ${monthDay(first, String(first.getDate()))} ${clock(first)}`];
}

function currentTitle(page: ConversationPage): string[] {
  return ["current context", turns(page.total_turns), ...(page.has_more_before ? [] : since(page.messages[0]))];
}

export function everyThreadFrame(recent: RecentMessages): SegmentFrame {
  return {
    title: ["all threads", `last ${turns(recent.turns)}`, ...since(recent.messages[0])].join(` ${DOT} `),
    older: undefined,
    newer: undefined,
    empty: "(no messages in any thread)",
    opening: undefined,
    closing: undefined,
  };
}

export function segmentFrame(page: ConversationPage, now: Date): SegmentFrame {
  const shown = page.messages.filter((message) => message.role === "user" && !isToolResults(message)).length;
  const title = page.segment === null ? currentTitle(page) : [segmentDetail(page.segment, now)];
  if (page.has_more_before) title.push(`last ${turns(shown)} shown`);
  const previous = page.previous_segment;
  const older = previous === null ? undefined : [
    `previous: ${segmentName(previous)}`,
    ...(page.segment === null ? [...segmentDates(previous, now), turns(previous.turn_count)] : []),
    `shore log --segment ${String(previous.index)}`,
  ].join(` ${DOT} `);
  const next = page.next_segment;
  const after = next === null ? `next: current context ${DOT} shore log` : `next: ${segmentName(next)} ${DOT} shore log --segment ${String(next.index)}`;
  return {
    title: title.join(` ${DOT} `),
    older,
    newer: page.segment === null ? undefined : after,
    empty: page.segment === null ? "(no messages in current context)" : "(no messages in this segment)",
    opening: page.has_more_before ? undefined : page.handover ?? undefined,
    closing: page.segment?.handover ?? undefined,
  };
}

function plainHandover(title: string, handover: string): string {
  return `--- ${title} ---\n${handover}\n\n`;
}

export function handoverSection(screen: Screen, title: string, handover: string): string {
  if (!screen.decorated) return plainHandover(title, handover);
  return `${painted(screen, "muted", ruled(`${RULE}${RULE} ${title} `, screen.width))}\n${handover}\n\n`;
}

const OPENS_WITH = "Opening handover";
const CLOSED_WITH = "Compaction handover";

export function segmentBoundary(screen: Screen, index: number): string {
  const label = ` earlier messages archived as segment ${String(index)} ${DOT} new context starts here `;
  if (!screen.decorated) return `---${label}---\n\n`;
  const room = screen.width - Array.from(label).length;
  const left = Math.floor(room / 2);
  const line = room > 0 ? `${RULE.repeat(left)}${label}${RULE.repeat(room - left)}` : label.trim();
  return `${painted(screen, "muted", line)}\n\n`;
}

function blockRenders(filter: LogParts, block: ContentBlock): block is Rendered {
  if (block.type === "text") return block.text !== "";
  if (block.type === "thinking") return filter.reasoning && block.thinking !== "";
  return (block.type === "tool_use" || block.type === "tool_result") && filter.tools;
}

function renders(message: Shown, filter: LogParts): boolean {
  if (message.images.length > 0 || message.failed !== undefined) return true;
  return message.content_blocks.length === 0 ? message.content !== "" : message.content_blocks.some((block) => blockRenders(filter, block));
}

function resultOf(block: Extract<ContentBlock, { type: "tool_result" }>): { failed: boolean; output: string } {
  return { failed: block.is_error === true, output: typeof block.content === "string" ? block.content : "" };
}

function cutOffCalls(message: Shown, filter: LogParts): readonly UnfinishedCall[] {
  return filter.tools ? message.cut_off ?? [] : [];
}

function drawnCutOff(screen: Screen, call: UnfinishedCall): string {
  return sigilHeader(screen, SIGIL.error, `${toolHeader(call)} ${DOT} Cut off before it ran`, "bad") + drawnInput(screen, call.input);
}

function drawnInput(screen: Screen, input: unknown): string {
  const text = formatToolInput(input, MAX_TOOL_INPUT);
  return text === undefined ? "" : processBody(screen, text);
}

function toolHeader(block: UnfinishedCall): string {
  const arg = primaryToolArg(block.input);
  return arg === undefined ? block.name : `${block.name} ${DOT} ${arg}`;
}

export function heading(screen: Screen, name: string, time: string, tone: Tone | number): string {
  return `${painted(screen, tone, ruled(`${RULE}${RULE} ${name} ${DOT} ${time} `, screen.width))}\n`;
}

function drawnBlock(screen: Screen, block: Rendered): string {
  if (block.type === "text") return `${block.text}\n`;
  if (block.type === "thinking") return sigilHeader(screen, SIGIL.thinking, "Thinking", "thinking") + textLines(reflowReasoning(block.thinking)).map((line) => thinkingLine(screen, line)).join("");
  if (block.type === "tool_use") return sigilHeader(screen, SIGIL.tool, toolHeader(block), "warn") + drawnInput(screen, block.input);
  const { failed, output } = resultOf(block);
  return sigilHeader(screen, failed ? SIGIL.error : SIGIL.ok, failed ? "error" : "result", failed ? "bad" : "good") + processBody(screen, formatToolOutput(output));
}

function drawnContent(screen: Screen, message: Shown, filter: LogParts): string {
  if (message.content_blocks.length === 0) return message.content === "" ? "" : `${message.content}\n`;
  let text = "";
  let previous: boolean | undefined;
  for (const block of message.content_blocks.filter((candidate) => blockRenders(filter, candidate))) {
    const process = block.type !== "text";
    if (previous === true && process) text += channelRule(screen);
    else if (previous !== undefined && (previous || process)) text += "\n";
    previous = process;
    text += drawnBlock(screen, block);
  }
  return text;
}

function plainBody(body: string): string {
  return textLines(body).map((line) => `${GUTTER}${line}\n`).join("");
}

function plainBlock(block: Rendered): string {
  if (block.type === "text") return `${block.text}\n`;
  if (block.type === "thinking") return `[thinking] ${block.thinking}\n`;
  if (block.type === "tool_use") return `[tool: ${block.name}]\n${plainBody(formatToolInput(block.input, MAX_TOOL_INPUT) ?? "")}`;
  const { failed, output } = resultOf(block);
  return `[${failed ? "error" : "result"}]\n${plainBody(formatToolOutput(output))}`;
}

function plainContent(message: Shown, filter: LogParts): string {
  if (message.content_blocks.length === 0) return message.content === "" ? "" : `${message.content}\n`;
  return message.content_blocks.filter((block) => blockRenders(filter, block)).map(plainBlock).join("");
}

function attachmentLabel(image: ImageRef): string {
  const caption = image.caption ?? (image.file === true ? image.name : undefined) ?? "";
  return caption === "" ? image.path.slice(image.path.lastIndexOf("/") + 1) : caption;
}

export function drawnLog(screen: Screen, messages: readonly Shown[], frame: SegmentFrame | undefined, name: string, filter: LogParts): string {
  let text = "";
  if (frame !== undefined) {
    text += `${painted(screen, "muted", ruled(`${RULE}${RULE} ${frame.title} `, screen.width))}\n`;
    if (frame.older !== undefined) text += `${painted(screen, "muted", frame.older)}\n`;
    text += "\n";
    if (frame.opening !== undefined) text += handoverSection(screen, OPENS_WITH, frame.opening);
    if (messages.length === 0) text += `${painted(screen, "muted", frame.empty)}\n\n`;
  }
  let previousDay: string | undefined;
  for (const message of messages.filter((candidate) => renders(candidate, filter) || cutOffCalls(candidate, filter).length > 0)) {
    const at = parseTimestamp(message.timestamp);
    const time = at === undefined ? "" : formatTime(at, previousDay);
    if (at !== undefined) previousDay = dayOf(at);
    if (!isToolResults(message)) text += speakerHeading(screen, message.role, name, message.thread === undefined ? time : `${message.thread} ${DOT} ${time}`);
    text += drawnContent(screen, message, filter);
    text += message.images.map((image) => `${GUTTER}${painted(screen, "warn", `\u{1F4CE} ${attachmentLabel(image)}`)}\n`).join("");
    for (const call of cutOffCalls(message, filter)) text += drawnCutOff(screen, call);
    if (message.failed !== undefined) text += `${GUTTER}${painted(screen, "bad", `Reply failed partway through: ${message.failed}`)}\n`;
    text += "\n";
  }
  if (frame?.closing !== undefined) text += handoverSection(screen, CLOSED_WITH, frame.closing);
  if (frame?.newer !== undefined) text += `${painted(screen, "muted", frame.newer)}\n`;
  return text;
}

function speakerHeading(screen: Screen, role: Message["role"], name: string, time: string): string {
  if (role === "user") return heading(screen, "You", time, "active");
  if (role === "assistant") return heading(screen, name, time, speakerTone(name));
  return heading(screen, "system", time, "muted");
}

function plainSpeaker(role: Message["role"], name: string): string {
  return role === "user" ? "you" : role === "assistant" ? name : role;
}

export function plainLog(messages: readonly Shown[], frame: SegmentFrame | undefined, name: string, filter: LogParts): string {
  let text = "";
  if (frame !== undefined) {
    text += `--- ${frame.title} ---\n`;
    if (frame.older !== undefined) text += `--- ${frame.older} ---\n`;
    text += "\n";
    if (frame.opening !== undefined) text += plainHandover(OPENS_WITH, frame.opening);
    if (messages.length === 0) text += `${frame.empty}\n\n`;
  }
  for (const message of messages.filter((candidate) => renders(candidate, filter))) {
    const at = parseTimestamp(message.timestamp);
    const speaker = plainSpeaker(message.role, name);
    text += `${message.thread === undefined ? speaker : `${speaker} in ${message.thread}`} [${at === undefined ? "" : clock(at)}]:\n${plainContent(message, filter)}${message.failed === undefined ? "" : `[failed] ${message.failed}\n`}\n`;
  }
  if (frame?.closing !== undefined) text += plainHandover(CLOSED_WITH, frame.closing);
  if (frame?.newer !== undefined) text += `--- ${frame.newer} ---\n`;
  return text;
}

export function messageWords(message: Pick<Message, "content" | "content_blocks">): string {
  if (message.content_blocks.length === 0) return message.content === "" ? "" : `${message.content}\n`;
  return message.content_blocks.map((block) => (block.type === "text" && block.text !== "" ? `${block.text}\n` : "")).join("");
}

function speakerLine(screen: Screen, role: Message["role"], name: string, time: string): string {
  return screen.decorated ? speakerHeading(screen, role, name, time) : `${plainSpeaker(role, name)} [${time}]:\n`;
}

export function followedMessage(screen: Screen, env: Env, message: Pick<NewMessage, "role" | "content" | "timestamp"> & Partial<Pick<NewMessage, "images">>, name: string): string {
  const at = parseTimestamp(message.timestamp);
  return `${speakerLine(screen, message.role, name, at === undefined ? "" : clock(at))}${message.content}\n\n${pictures(env, message.images ?? [])}`;
}

export function followedReplyStart(screen: Screen, name: string, now: Date, regenerated = false): string {
  return speakerLine(screen, "assistant", name, regenerated ? `${clock(now)} ${DOT} regenerated` : clock(now));
}
