import type { OperationInput } from "../operations/types.ts";
import type { CompactionReport, FoundMessage, MessageCopy, SegmentsResult, SegmentSummary } from "../protocol/operations.ts";
import { charCount, screenOf, sectionHeader, type Screen } from "./drawing.ts";
import { connect } from "./session.ts";
import { flag, list, optional, text, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { drawnLog, plainLog, turns } from "./transcript.ts";
import { note, padEnd, row } from "./vocab.ts";

const INDENT = "      ";
const QUIET = { reasoning: false, tools: false } as const;

function copyLabel(copy: MessageCopy): string {
  if (copy.segment === null) return `${copy.thread}, not compacted`;
  return copy.excluded ? `${copy.thread} segment ${String(copy.segment)}, excluded` : `${copy.thread} segment ${String(copy.segment)}`;
}

export function foundLines(found: readonly FoundMessage[]): string {
  const width = Math.max(...found.map((message) => charCount(message.msg_id)));
  return found.flatMap((message) => {
    const labels = message.copies.length === 0 ? ["not found"] : message.copies.map(copyLabel);
    return labels.map((label, place) => `${padEnd(place === 0 ? message.msg_id : "", width)}  ${label}\n`);
  }).join("");
}

function memoryMoved(segment: SegmentSummary): string | undefined {
  const { memory_before: before, memory_after: after } = segment;
  if (after === null) return undefined;
  if (before === null) return `root..${after}`;
  return before === after ? `unchanged ${after}` : `${before}..${after}`;
}

export function segmentRow(segment: SegmentSummary): string {
  const excluded = segment.excluded ? "  excluded" : "";
  const label = segment.label === null ? "" : `  ${segment.label}`;
  let drawn = `#${padEnd(String(segment.index), 4)} ${segment.first_message_at ?? "?"} → ${segment.last_message_at ?? "?"}  ${turns(segment.turn_count)}${excluded}${label}\n`;
  if (segment.note !== null) drawn += `${INDENT}${segment.note}\n`;
  const memory = memoryMoved(segment);
  return memory === undefined ? drawn : `${drawn}${INDENT}memory: ${memory}\n`;
}

export function segmentsText(screen: Screen, data: SegmentsResult): string {
  if ("found" in data) return foundLines(data.found);
  if ("segments" in data) return data.segments.length === 0 ? note(screen, "(no segments recorded)") : data.segments.map(segmentRow).join("");
  if ("messages" in data) {
    if (data.messages.length === 0) return segmentRow(data.segment) + note(screen, "(no messages recorded)");
    const log = screen.decorated ? drawnLog(screen, data.messages, undefined, data.character, QUIET) : plainLog(data.messages, undefined, data.character, QUIET);
    return `${segmentRow(data.segment)}\n${log}`;
  }
  if (data.skipped === true) return `Segment ${String(data.segment.index)} already has a label: ${data.segment.label ?? "?"}. Use --replace to write a new one.\n`;
  return segmentRow(data.segment);
}

export function compactText(screen: Screen, data: CompactionReport): string {
  const verb = data.dry_run ? "would be compacted" : "compacted";
  return `${sectionHeader(screen, "Compaction", data.dry_run ? "dry run" : "")}${row(screen, "Character", data.character)}${row(screen, "Turns", `${String(data.compacted_turns)} ${verb}, ${String(data.retained_turns)} kept`)}\n`;
}

async function compact(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const keep = text(invocation, "keep_turns");
  const data = await connection.operation("compact", optional("keep_turns", keep === undefined ? undefined : Number(keep)), terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(compactText(screenOf(terminal), data));
}

function segments(args: (invocation: Invocation) => OperationInput<"segments">): (invocation: Invocation) => Promise<void> {
  return async (invocation) => {
    const { terminal } = invocation;
    const { connection } = await connect(invocation);
    const data = await connection.operation("segments", args(invocation), terminal);
    if (flag(invocation, "json")) printJson(terminal, data);
    else terminal.out(segmentsText(screenOf(terminal), data));
  };
}

function indexOf(invocation: Invocation): number {
  return Number(text(invocation, "index"));
}

function at(action: "show" | "exclude" | "include"): (invocation: Invocation) => OperationInput<"segments"> {
  return (invocation) => ({ action, index: indexOf(invocation) });
}

function labelArgs(invocation: Invocation): OperationInput<"segments"> {
  if (!flag(invocation, "auto")) return { action: "label", index: indexOf(invocation), value: text(invocation, "label") ?? null };
  return { action: "label", index: indexOf(invocation), auto: true, ...optional("replace", flag(invocation, "replace") || undefined), ...optional("model", text(invocation, "model")) };
}

const INDEX: ArgSpec = { name: "INDEX", help: "", check: wholeNumber(U32_MAX), completes: "segments" };

export const COMPACT: CommandSpec = {
  name: "compact",
  about: "Compact the conversation now, moving its older turns into a segment",
  more: "A reply you haven't read yet stays, with everything after it. `shore log\n--segment N` reads a segment.",
  readsThread: true,
  args: [{ name: "KEEP_TURNS", optional: true, check: wholeNumber(U32_MAX), help: "How many of your latest turns to keep; 0 keeps none. Defaults to compaction.keep_recent_turns" }],
  options: [{ long: "json", help: "Output raw JSON" }],
  run: compact,
};

export const SEGMENTS: CommandSpec = {
  name: "segments",
  about: "List the segments of compacted turns, or label, note or exclude one",
  readsThread: true,
  options: [{ long: "json", inherited: true, help: "Output raw JSON" }],
  run: segments(() => ({ action: "list" })),
  commands: [
    { name: "show", about: "Show the messages stored in a segment", readsThread: true, args: [INDEX], run: segments(at("show")) },
    {
      name: "find",
      about: "Show which thread and segment hold each message, given the message ids that chat log search results show",
      readsThread: true,
      args: [{ name: "MSG_ID", help: "", many: true }],
      run: segments((invocation) => ({ action: "find", msg_ids: [...list(invocation, "msg_id")] })),
    },
    { name: "exclude", about: "Exclude a segment from search, so the character won't find it when it searches past conversations", readsThread: true, args: [INDEX], run: segments(at("exclude")) },
    { name: "include", about: "Include an excluded segment in search again", readsThread: true, args: [INDEX], run: segments(at("include")) },
    {
      name: "label",
      about: "Set a segment label, omit LABEL to clear it, or have a model write one with --auto",
      readsThread: true,
      args: [INDEX, { name: "LABEL", help: "", optional: true }],
      options: [
        { long: "auto", conflicts: ["label"], help: "Ask a model to label the segment; one that already has a label is left alone" },
        { long: "replace", requires: "auto", help: "With --auto, write a new label over the one the segment has" },
        { long: "model", value: "MODEL", requires: "auto", completes: "models", help: "With --auto, the model to ask instead of the chat model" },
      ],
      run: segments(labelArgs),
    },
    {
      name: "note",
      about: "Set a segment note, or omit NOTE to clear it",
      readsThread: true,
      args: [INDEX, { name: "NOTE", help: "", optional: true }],
      run: segments((invocation) => ({ action: "note", index: indexOf(invocation), value: text(invocation, "note") ?? null })),
    },
  ],
};
