import type { OperationInput } from "../operations/types.ts";
import type { CompactionReport, FoundMessage, MessageCopy, SegmentsResult, SegmentSummary } from "../protocol/operations.ts";
import { required } from "../util/required.ts";
import { charCount, screenOf, type Screen } from "./drawing.ts";
import { PURGE_OPTIONS, purgeSegment } from "./purge.ts";
import { connect } from "./session.ts";
import { clearable, cleared, flag, list, optional, switched, text, toggle, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { drawnLog, parseTimestamp, plainLog, span, turns } from "./transcript.ts";
import { empty, note, padEnd, padStart, section } from "./vocab.ts";

const QUIET = { reasoning: false, tools: false } as const;

function copyLabel(copy: MessageCopy): string {
  if (copy.segment === null) return `${copy.thread} (current context)`;
  return copy.excluded ? `${copy.thread} segment ${String(copy.segment)} (excluded)` : `${copy.thread} segment ${String(copy.segment)}`;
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

export function segmentRow(segment: SegmentSummary, now: Date = new Date(), width = 1): string {
  const first = parseTimestamp(segment.first_message_at ?? "");
  const last = parseTimestamp(segment.last_message_at ?? "") ?? first;
  const when = first === undefined || last === undefined ? [] : [span(first, last, now)];
  const detail = [...when, turns(segment.turn_count), ...(segment.excluded ? ["excluded from search"] : [])].join(" · ");
  const index = padStart(String(segment.index), width);
  const under = " ".repeat(charCount(index) + 4);
  let drawn = `  ${index}  ${segment.label === null ? detail : `${segment.label}  ${detail}`}\n`;
  if (segment.note !== null) drawn += `${under}${segment.note}\n`;
  const memory = memoryMoved(segment);
  return memory === undefined ? drawn : `${drawn}${under}memory: ${memory}\n`;
}

export function segmentsText(screen: Screen, data: SegmentsResult, now: Date = new Date()): string {
  if ("found" in data) return foundLines(data.found);
  if ("segments" in data) {
    const heading = section(screen, "segments", data.thread);
    if (data.segments.length === 0) return heading + empty(screen, "no compacted segments");
    const width = Math.max(...data.segments.map((segment) => String(segment.index).length));
    return heading + data.segments.map((segment) => segmentRow(segment, now, width)).join("");
  }
  if ("messages" in data) {
    if (data.messages.length === 0) return segmentRow(data.segment, now) + empty(screen, "no messages");
    const log = screen.decorated ? drawnLog(screen, data.messages, undefined, data.character, QUIET) : plainLog(data.messages, undefined, data.character, QUIET);
    return `${segmentRow(data.segment, now)}\n${log}`;
  }
  if ("handover" in data) return data.handover === null ? "" : `${data.handover}\n`;
  if (data.skipped === true) return `Segment ${String(data.segment.index)} already has label "${data.segment.label ?? "?"}"; pass --replace to overwrite\n`;
  return segmentRow(data.segment, now);
}

export function compactText(screen: Screen, data: CompactionReport): string {
  const kept = data.kept_unread === true ? "the unread reply" : data.retained_turns === 0 ? "0 turns" : `last ${turns(data.retained_turns)}`;
  if (data.dry_run) return `Would compact ${turns(data.compacted_turns)} and keep ${kept}\n`;
  const compacted = `Compacted ${turns(data.compacted_turns)} and kept ${kept}\n`;
  return data.handover === undefined ? compacted : `${compacted}\n${section(screen, "handover")}${data.handover}\n\n${note(screen, "Run `shore handover --edit` to edit")}`;
}

async function compact(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const keep = text(invocation, "keep_turns");
  const dry = flag(invocation, "dry-run");
  const handover = flag(invocation, "no-handover") ? false : undefined;
  if (!dry && handover !== false && terminal.errIsTerminal) terminal.err(`Generating handover with ${character}...\n`);
  const data = await connection.operation("compact", { ...optional("keep_turns", keep === undefined ? undefined : Number(keep)), ...optional("handover", handover), ...optional("focus", text(invocation, "focus")), ...optional("dry_run", dry || undefined) }, terminal);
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

function segmentChanges(invocation: Invocation): OperationInput<"segments">[] {
  const index = indexOf(invocation);
  const changes: OperationInput<"segments">[] = [];
  const label = cleared(invocation, "label");
  if (label !== undefined) changes.push({ action: "label", index, value: label });
  if (flag(invocation, "auto-label")) changes.push({ action: "label", index, auto: true, ...optional("replace", flag(invocation, "replace") || undefined), ...optional("model", text(invocation, "model")) });
  const segmentNote = cleared(invocation, "note");
  if (segmentNote !== undefined) changes.push({ action: "note", index, value: segmentNote });
  const excluded = switched(invocation, "exclude");
  if (excluded !== undefined) changes.push({ action: excluded ? "exclude" : "include", index });
  return changes;
}

async function setSegment(invocation: Invocation): Promise<void> {
  const changes = segmentChanges(invocation);
  if (changes.length === 0) throw new Error("no changes specified; see `shore segments set --help`");
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const json = flag(invocation, "json");
  const screen = screenOf(terminal);
  let data: SegmentsResult | undefined;
  for (const [at, args] of changes.entries()) {
    data = await connection.operation("segments", args, terminal);
    if (!json && at < changes.length - 1 && "skipped" in data && data.skipped) terminal.out(segmentsText(screen, data));
  }
  const last = required(data);
  if (json) printJson(terminal, last);
  else terminal.out(segmentsText(screen, last));
}

const INDEX: ArgSpec = { name: "INDEX", help: "Segment index from `shore segments`", check: wholeNumber(U32_MAX), completes: "segments" };

export const COMPACT: CommandSpec = {
  name: "compact",
  about: "Generate a handover and archive older turns",
  more: "Uses the thread's chat model to generate a handover summary, moves older turns into an archived segment, and prepends the handover to the current context. View or edit the handover with `shore handover`, and inspect archived segments with `shore log --segment INDEX`. Unread replies and subsequent messages are retained. If handover generation fails, no turns are compacted. Pass --no-handover to archive older turns without one.",
  examples: ["shore compact", "shore compact 5 --focus 'the plan for the garden'", "shore compact 0", "shore compact --no-handover"],
  readsThread: true,
  args: [{ name: "KEEP_TURNS", optional: true, check: wholeNumber(U32_MAX), help: "Number of recent turns to keep, or 0 for none (default: compaction.keep_recent_turns)" }],
  options: [
    { long: "focus", value: "TEXT", help: "Topics or details to emphasize in the handover" },
    { long: "no-handover", conflicts: ["focus"], help: "Archive older turns without generating a handover" },
    { long: "dry-run", help: "Preview turn counts without compacting" },
    { long: "json", help: "Output raw JSON" },
  ],
  run: compact,
};

export const SEGMENTS: CommandSpec = {
  name: "segments",
  about: "List, search, update, or purge archived segments",
  more: "Archived segments hold turns moved out of active context by compaction. View a segment with `shore log --segment INDEX`.",
  readsThread: true,
  options: [{ long: "json", inherited: true, help: "Output raw JSON" }],
  run: segments(() => ({ action: "list" })),
  commands: [
    {
      name: "find",
      about: "Locate threads and segments containing message IDs",
      more: "Accepts message IDs returned by chat log search.",
      readsThread: true,
      args: [{ name: "MSG_ID", help: "Message ID, e.g. m_3f9a...", many: true }],
      run: segments((invocation) => ({ action: "find", msg_ids: [...list(invocation, "msg_id")] })),
    },
    {
      name: "set",
      about: "Update a segment's label, note, or search exclusion",
      more: "Multiple options can be combined.",
      examples: ["shore segments set 3 --label 'The storm'", "shore segments set 3 --auto-label --replace", "shore segments set 4 --note 'keep for later' --exclude"],
      readsThread: true,
      args: [INDEX],
      options: [
        ...clearable({ long: "label", value: "LABEL", help: "Label displayed in `shore segments`" }, "Clear label"),
        { long: "auto-label", conflicts: ["label", "no-label"], help: "Generate a label using a model (skips segments that already have one)" },
        { long: "replace", requires: "auto-label", help: "Overwrite existing label (requires --auto-label)" },
        { long: "model", value: "MODEL", requires: "auto-label", completes: "models", help: "Model to use for label generation instead of the chat model (requires --auto-label)" },
        ...clearable({ long: "note", value: "NOTE", help: "Note displayed under the segment" }, "Clear note"),
        ...toggle("exclude", "Exclude segment from character search", "Include segment in character search"),
      ],
      run: setSegment,
    },
    {
      name: "purge",
      about: "Purge all messages in a segment and their associated artifacts",
      more: "Behaves like `shore msg purge`. The segment remains listed as empty and excluded from search.",
      readsThread: true,
      args: [INDEX],
      options: [...PURGE_OPTIONS],
      run: purgeSegment,
    },
  ],
};
