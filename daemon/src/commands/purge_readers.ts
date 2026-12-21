import { naiveInZone } from "../ledger/zoned.ts";
import type { ContentBlock, Message } from "../engine/types.ts";

export type ReaderMatch = "id" | "time" | "text";

export interface PurgedSpan {
  thread: string;
  ids: readonly string[];
  messages: readonly Message[];
  from: number;
  to: number;
}

export interface Reader {
  thread: string;
  msg_id: string;
  at: string;
  tool: string;
  matched: ReaderMatch;
}

export interface ThreadMessages {
  thread: string;
  messages: readonly Message[];
}

const NEEDLE_CHARS = 40;
const MAX_NEEDLES = 400;
const MAX_READERS = 100;
const STAMP = /\b(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g;
const MINUTE_MS = 60_000;

function blockText(block: ContentBlock): string[] {
  if (block.type === "text") return [block.text];
  if (block.type === "thinking") return [block.thinking];
  if (block.type === "tool_use") return [JSON.stringify(block.input)];
  if (block.type === "tool_result") return typeof block.content === "string" ? [block.content] : block.content.flatMap(blockText);
  return [];
}

export function textNeedles(messages: readonly Message[]): string[] {
  const needles = new Set<string>();
  for (const message of messages) {
    const texts = [message.content, ...message.content_blocks.flatMap(blockText), ...(message.alternatives ?? []).map((alternative) => alternative.content)];
    for (const line of texts.flatMap((text) => text.split("\n"))) {
      const trimmed = line.trim();
      if (Array.from(trimmed).length >= NEEDLE_CHARS) needles.add(Array.from(trimmed).slice(0, NEEDLE_CHARS).join(""));
      if (needles.size >= MAX_NEEDLES) return [...needles];
    }
  }
  return [...needles];
}

function stampsIn(text: string, zone: string): number[] {
  const found: number[] = [];
  for (const [, day, hour, minute, second, offset] of text.matchAll(STAMP)) {
    const iso = `${day ?? ""}T${hour ?? ""}:${minute ?? ""}:${second ?? "00"}`;
    if (offset !== undefined) {
      found.push(Date.parse(`${iso}${offset === "Z" ? "Z" : offset.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2")}`));
      continue;
    }
    const naive = Date.parse(`${iso}Z`);
    if (Number.isNaN(naive)) continue;
    found.push(naive, naive - (naiveInZone(naive, zone) - naive));
  }
  return found.filter((at) => !Number.isNaN(at));
}

function matchOf(texts: readonly string[], spans: readonly PurgedSpan[], needles: readonly string[], zone: string): ReaderMatch | undefined {
  const ids = spans.flatMap((span) => span.ids);
  if (texts.some((text) => ids.some((id) => text.includes(id)))) return "id";
  if (texts.some((text) => stampsIn(text, zone).some((at) => spans.some((span) => at >= Math.floor(span.from / MINUTE_MS) * MINUTE_MS && at <= span.to)))) return "time";
  if (texts.some((text) => needles.some((needle) => text.includes(needle)))) return "text";
  return undefined;
}

interface Read {
  call: string;
  message: Message;
  tool: string;
  matched: ReaderMatch;
}

function readsIn(messages: readonly Message[], spans: readonly PurgedSpan[], needles: readonly string[], zone: string): Read[] {
  const since = Math.min(...spans.map((span) => span.from));
  const gone = new Set(spans.flatMap((span) => span.messages.map((message) => message.msg_id)));
  const uses = new Map<string, { message: Message; tool: string; texts: string[] }>();
  for (const message of messages) {
    if (gone.has(message.msg_id) || !(Date.parse(message.timestamp) >= since)) continue;
    for (const block of message.content_blocks) {
      if (block.type === "tool_use") uses.set(block.id, { message, tool: block.name, texts: [JSON.stringify(block.input)] });
      if (block.type === "tool_result") uses.get(block.tool_use_id)?.texts.push(...blockText(block));
    }
  }
  return [...uses].flatMap(([call, { message, tool, texts }]) => {
    const matched = matchOf(texts, spans, needles, zone);
    return matched === undefined ? [] : [{ call, message, tool, matched }];
  });
}

export function findReaders(threads: readonly ThreadMessages[], spans: readonly PurgedSpan[], zone: string): Reader[] {
  const needles = textNeedles(spans.flatMap((span) => span.messages));
  const readers: Reader[] = [];
  for (const { thread, messages } of threads) {
    for (const read of readsIn(messages, spans, needles, zone)) {
      readers.push({ thread, msg_id: read.message.msg_id, at: read.message.timestamp, tool: read.tool, matched: read.matched });
      if (readers.length >= MAX_READERS) return readers;
    }
  }
  return readers;
}

export function readingCalls(spans: readonly PurgedSpan[], zone: string): (messages: readonly Message[]) => Set<string> {
  const needles = textNeedles(spans.flatMap((span) => span.messages));
  return (messages) => new Set(readsIn(messages, spans, needles, zone).map((read) => read.call));
}
