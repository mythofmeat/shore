import type { OperationInput } from "../operations/types.ts";
import type { CompactionReport, FoundMessage, MessageCopy, SegmentsResult, SegmentSummary } from "../protocol/operations.ts";
import { required } from "../util/required.ts";
import { charCount, screenOf, type Screen } from "./drawing.ts";
import { purgeSegment } from "./purge.ts";
import { connect } from "./session.ts";
import { clearable, cleared, flag, list, optional, switched, text, toggle, U32_MAX, wholeNumber, type ArgSpec, type CommandSpec, type Invocation } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { drawnLog, parseTimestamp, plainLog, span, turns } from "./transcript.ts";
import { empty, note, padEnd, padStart, section } from "./vocab.ts";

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
    if (data.segments.length === 0) return heading + empty(screen, "nothing compacted yet");
    const width = Math.max(...data.segments.map((segment) => String(segment.index).length));
    return heading + data.segments.map((segment) => segmentRow(segment, now, width)).join("");
  }
  if ("messages" in data) {
    if (data.messages.length === 0) return segmentRow(data.segment, now) + empty(screen, "no messages recorded");
    const log = screen.decorated ? drawnLog(screen, data.messages, undefined, data.character, QUIET) : plainLog(data.messages, undefined, data.character, QUIET);
    return `${segmentRow(data.segment, now)}\n${log}`;
  }
  if ("handover" in data) return data.handover === null ? "" : `${data.handover}\n`;
  if (data.skipped === true) return `Segment ${String(data.segment.index)} already has a label: ${data.segment.label ?? "?"}; add --replace to write a new one\n`;
  return segmentRow(data.segment, now);
}

export function compactText(screen: Screen, data: CompactionReport): string {
  const kept = data.retained_turns === 0 ? "none" : `the last ${turns(data.retained_turns)}`;
  if (data.dry_run) return `Would compact ${turns(data.compacted_turns)} and keep ${kept}\n`;
  const compacted = `Compacted ${turns(data.compacted_turns)} and kept ${kept}\n`;
  return data.handover === undefined ? compacted : `${compacted}\n${section(screen, "handover")}${data.handover}\n\n${note(screen, "`shore handover --edit` changes it")}`;
}

async function compact(invocation: Invocation): Promise<void> {
  const { terminal } = invocation;
  const { connection, character } = await connect(invocation);
  const keep = text(invocation, "keep_turns");
  const dry = flag(invocation, "dry-run");
  if (!dry && terminal.errIsTerminal) terminal.err(`Waiting for ${character} to write the handover…\n`);
  const data = await connection.operation("compact", { ...optional("keep_turns", keep === undefined ? undefined : Number(keep)), ...optional("focus", text(invocation, "focus")), ...optional("dry_run", dry || undefined) }, terminal);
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
  if (changes.length === 0) throw new Error("say what to change; `shore segments set --help` lists what can be");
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

const INDEX: ArgSpec = { name: "INDEX", help: "The segment's number, as `shore segments` lists it", check: wholeNumber(U32_MAX), completes: "segments" };

export const COMPACT: CommandSpec = {
  name: "compact",
  about: "Have the character write a handover, and move older turns out of the context",
  more: "The character writes a handover from the thread as it stands, in a call to the thread's own chat model. The older turns then move out of the model's context into a segment, and the thread opens with the handover instead. `shore handover` shows it, and --edit changes it. The character can still search a segment, and `shore log --segment INDEX` shows one. A reply you haven't read yet stays, with everything after it. If the handover can't be written, nothing is compacted.",
  examples: ["shore compact", "shore compact 5 --focus 'the plan for the garden'", "shore compact 0"],
  readsThread: true,
  args: [{ name: "KEEP_TURNS", optional: true, check: wholeNumber(U32_MAX), help: "How many of the latest turns to keep, 0 for none; defaults to compaction.keep_recent_turns" }],
  options: [
    { long: "focus", value: "TEXT", help: "What the handover should make sure to cover" },
    { long: "dry-run", help: "Only say how many turns would be compacted" },
    { long: "json", help: "Output raw JSON" },
  ],
  run: compact,
};

export const SEGMENTS: CommandSpec = {
  name: "segments",
  about: "List compacted segments, find messages in them, or change one",
  more: "A segment holds turns that compacting moved out of the model's context. `shore log --segment INDEX` shows one.",
  readsThread: true,
  options: [{ long: "json", inherited: true, help: "Output raw JSON" }],
  run: segments(() => ({ action: "list" })),
  commands: [
    {
      name: "find",
      about: "Find which thread and segment hold each message",
      more: "Takes the message ids that the character's chat log searches show.",
      readsThread: true,
      args: [{ name: "MSG_ID", help: "A message id, such as m_3f9a…", many: true }],
      run: segments((invocation) => ({ action: "find", msg_ids: [...list(invocation, "msg_id")] })),
    },
    {
      name: "set",
      about: "Label a segment, note it, or hide it from the character's searches",
      more: "Give as many changes as you like.",
      examples: ["shore segments set 3 --label 'The storm'", "shore segments set 3 --auto-label --replace", "shore segments set 4 --note 'keep for later' --exclude"],
      readsThread: true,
      args: [INDEX],
      options: [
        ...clearable({ long: "label", value: "LABEL", help: "The label `shore segments` shows" }, "Clear the label"),
        { long: "auto-label", conflicts: ["label", "no-label"], help: "Ask a model to write the label; a segment that already has one is left alone" },
        { long: "replace", requires: "auto-label", help: "With --auto-label, write a new label over the one the segment has" },
        { long: "model", value: "MODEL", requires: "auto-label", completes: "models", help: "With --auto-label, the model to ask instead of the chat model" },
        ...clearable({ long: "note", value: "NOTE", help: "A note shown under the segment" }, "Clear the note"),
        ...toggle("exclude", "Hide the segment from the character's searches", "Let the character's searches find it again"),
      ],
      run: setSegment,
    },
    {
      name: "purge",
      about: "Purge every message in a segment and everything they left behind",
      more: "Works as `shore msg purge` does. The segment stays in the list, empty and hidden from the character's searches.",
      readsThread: true,
      args: [INDEX],
      run: purgeSegment,
    },
  ],
};
