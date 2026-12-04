import type { OperationInput, OperationName } from "../operations/types.ts";
import { abbreviateModel, painted, primaryToolArg, processBody, screenOf, sectionHeader, SIGIL, sigilHeader, type Screen } from "./drawing.ts";
import { field, listed, natural, present, signed, text, textOr, whole } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, optional, text as given, U32_MAX, wholeNumber, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson, type Tone } from "./terminal.ts";
import { formatToolInput, formatToolOutput, MAX_TOOL_INPUT } from "./tool_display.ts";
import { formatTime, parseTimestamp } from "./transcript.ts";
import { index, note, padEnd } from "./vocab.ts";

const CALL_BODY_PREVIEW = 4000;
const DIFF_CHUNK_PREVIEW = 1200;
const TOOL_INPUT_PREVIEW = 200;
const RESULT_PREVIEW = 600;
const ENTRY = " ".repeat(16);
const ID_LIMIT = Number.MAX_SAFE_INTEGER;
const DIFF_FILLER = /^[,[\] \n]*$/;

const EVENT_TONES: Readonly<Record<string, Tone>> = {
  tick_fired: "active",
  message_sent: "good",
  wake: "good",
  recap_written: "good",
  message_skipped: "muted",
  tool_use: "active",
  dormant: "bad",
  call_failed: "bad",
  recap_missing: "warn",
  budget_paused: "warn",
};

const MERGED_FIELDS: ReadonlyMap<string, string> = new Map([
  ["text", "text"],
  ["thinking", "text"],
  ["reasoning_content", "reasoning"],
]);

function cut(body: string, max: number): string {
  const chars = Array.from(body);
  return chars.length <= max ? body : `${chars.slice(0, max).join("")}… (+${String(chars.length - max)} chars)`;
}

function flattened(body: string, max: number): string {
  return cut(body.replaceAll("\n", " "), max);
}

function stamper(raw: number): (stamp: string) => string {
  let previous: string | undefined;
  return (stamp) => {
    const date = parseTimestamp(stamp);
    if (date === undefined) return Array.from(stamp).slice(0, raw).join("");
    const shown = formatTime(date, previous);
    previous = date.toDateString();
    return shown;
  };
}

function served(data: unknown): string {
  return `${textOr(data, "provider", "?")}/${abbreviateModel(textOr(data, "model", "?"))}`;
}

function tokens(usage: unknown, cache: (read: number, write: number) => string): string {
  return `in=${String(whole(usage, "input_tokens"))} out=${String(whole(usage, "output_tokens"))} ${cache(whole(usage, "cache_read_tokens"), whole(usage, "cache_write_tokens"))}`;
}

function failure(data: unknown): string {
  const error = field(data, "error");
  return typeof error === "string" ? `  ERROR: ${error}` : "";
}

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function payloadBody(body: unknown): string {
  if (body === undefined || body === null) return "";
  return typeof body === "string" ? body : pretty(body);
}

function jsonPayload(body: string): string {
  try {
    return pretty(JSON.parse(body));
  } catch {
    return body;
  }
}

function merged(previous: unknown, next: unknown): boolean {
  const kind = text(next, "type");
  const key = MERGED_FIELDS.get(kind);
  if (key === undefined || text(previous, "type") !== kind) return false;
  const left = field(previous, key);
  const right = field(next, key);
  if (typeof left !== "string" || typeof right !== "string") return false;
  Object.assign(previous as object, { [key]: left + right });
  return true;
}

function streamPayload(body: string): string {
  const parsed = Bun.JSONL.parseChunk(body);
  if (!parsed.done || parsed.values.length === 0) return body;
  const events: unknown[] = [];
  for (const value of parsed.values) if (!merged(events.at(-1), value)) events.push(value);
  return events.map(pretty).join("\n");
}

function callRow(screen: Screen, entry: unknown): string {
  const usage = field(entry, "usage");
  const bytes = whole(entry, "request_bytes") + whole(entry, "response_bytes");
  return `${painted(screen, "muted", `  #${padEnd(String(signed(entry, "id") ?? 0), 6)}`)}${painted(screen, "active", padEnd(textOr(entry, "call_type", "?"), 18))}${painted(screen, "thinking", served(entry))}\n`
    + `${painted(screen, "muted", `          ${tokens(usage, (read, write) => `cache=${String(read)}/${String(write)}`)}  ${String(whole(entry, "duration_ms"))}ms  ${String(bytes)}B${failure(entry)}`)}\n`;
}

function oneCall(screen: Screen, call: unknown): string {
  const usage = field(call, "usage");
  const heading = `${sectionHeader(screen, "call payload", textOr(call, "call_id", "?"))}${painted(screen, "muted", `  ${textOr(call, "ts", "?")}  ${served(call)}  ${textOr(call, "call_type", "?")}  ${tokens(usage, (read, write) => `cache_read=${String(read)} cache_write=${String(write)}`)}  ${String(whole(call, "duration_ms"))}ms`)}\n`;
  const request = jsonPayload(payloadBody(field(call, "request")));
  const response = streamPayload(payloadBody(field(call, "response")));
  return `${heading}${painted(screen, "active", "  request:")}\n${cut(request, CALL_BODY_PREVIEW)}\n\n${painted(screen, "active", "  response:")}\n${cut(response, CALL_BODY_PREVIEW)}\n\n${note(screen, "(--json for the full, untruncated payload)")}`;
}

function hasWireBody(exchange: unknown): boolean {
  return present(exchange, "request_body") !== undefined || present(exchange, "response_body") !== undefined;
}

function wireExchanges(screen: Screen, wire: unknown): string {
  if (!Array.isArray(wire)) return "";
  if (wire.length === 0) return note(screen, "(no raw HTTP exchange recorded for this call)");
  const drawn = wire.map((exchange: unknown) => {
    const status = natural(field(exchange, "status"));
    const shown = status === undefined ? "-" : String(status);
    const bodies = ([["wire request", "request_body"], ["wire response", "response_body"]] as const).map(([label, key]) => {
      const body = payloadBody(field(exchange, key));
      return body === "" ? "" : `${painted(screen, "active", `  ${label}:`)}\n${body}\n`;
    }).join("");
    return `${painted(screen, "thinking", `  #${String(whole(exchange, "seq"))} ${textOr(exchange, "method", "?")} ${textOr(exchange, "url", "?")}`)}\n`
      + `${painted(screen, "muted", `     -> ${shown} ${text(exchange, "status_text")}  ${String(whole(exchange, "duration_ms"))}ms  ${String(whole(exchange, "request_bytes"))}B up / ${String(whole(exchange, "response_bytes"))}B down${failure(exchange)}`)}\n${bodies}\n`;
  }).join("");
  const hint = wire.some(hasWireBody) ? "" : note(screen, "(--wire for the request and response bodies)");
  return `${sectionHeader(screen, "wire", `${String(wire.length)} HTTP exchange(s)`)}${drawn}${hint}`;
}

function callDiff(screen: Screen, call: unknown, diff: unknown): string {
  const chunks = field(diff, "chunks");
  const bytes = field(diff, "bytes");
  let drawn = sectionHeader(screen, "call diff", `#${String(signed(diff, "from_call") ?? 0)} -> #${String(signed(diff, "to_call") ?? 0)}`)
    + `${painted(screen, "muted", `  ${textOr(call, "ts", "?")}  ${textOr(call, "call_type", "?")}  source=${textOr(diff, "source", "?")}`)}\n`
    + `${painted(screen, "muted", `  unchanged ${String(whole(chunks, "equal"))} chunks / ${String(whole(bytes, "equal"))}B   added ${String(whole(chunks, "added"))} / ${String(whole(bytes, "added"))}B   removed ${String(whole(chunks, "removed"))} / ${String(whole(bytes, "removed"))}B`)}\n\n`;
  let unchanged = 0;
  const skipped = (): string => {
    const line = unchanged > 0 ? `${painted(screen, "muted", `   … ${String(unchanged)} unchanged`)}\n` : "";
    unchanged = 0;
    return line;
  };
  for (const entry of listed(diff, "entries")) {
    const op = textOr(entry, "op", "equal");
    const body = text(entry, "text");
    if (op === "equal") unchanged += 1;
    else if (!DIFF_FILLER.test(body)) {
      const [tone, sign] = op === "added" ? (["good", "+"] as const) : (["bad", "-"] as const);
      drawn += `${skipped()}${painted(screen, tone, `  ${sign} ${flattened(body, DIFF_CHUNK_PREVIEW)}`)}\n`;
    }
  }
  return `${drawn}${skipped()}\n${note(screen, "(shore trace calls <id> for the call in full; --json for the raw diff)")}`;
}

export function callLogText(screen: Screen, data: unknown): string {
  if (field(data, "enabled") === false) return note(screen, "(call payload capture is disabled)");
  const call = present(data, "call");
  if (call !== undefined) {
    const diff = present(data, "diff");
    return (diff === undefined ? oneCall(screen, call) : callDiff(screen, call, diff)) + wireExchanges(screen, field(data, "wire"));
  }
  const entries = listed(data, "entries");
  if (entries.length === 0) return note(screen, "(no calls recorded)");
  return sectionHeader(screen, "call log", `${String(entries.length)} ${entries.length === 1 ? "call" : "calls"}`)
    + entries.map((entry) => callRow(screen, entry)).join("")
    + note(screen, "(shore trace calls <id> to dump one call; --json for raw)");
}

function transcriptEntry(screen: Screen, entry: unknown, stamp: (stamp: string) => string): string {
  const inner = field(entry, "entry");
  let drawn = `${painted(screen, "muted", `  ${padEnd(stamp(text(entry, "ts")), 14)}`)}${painted(screen, "active", `${textOr(entry, "call_type", "?")}#${String(whole(entry, "iteration"))}`)}${painted(screen, "thinking", `  ${served(entry)}`)}\n`
    + `${painted(screen, "muted", `${ENTRY}${text(entry, "finish_reason")}  ${tokens(field(entry, "usage"), (read, write) => `cache_read=${String(read)} cache_write=${String(write)}`)}`)}\n`;
  for (const block of listed(inner, "reasoning")) {
    if (typeof block === "string") drawn += `${painted(screen, "active", `${ENTRY}reasoning: `)}${block.trim()}\n`;
  }
  const said = text(inner, "text").trim();
  if (said !== "") drawn += `${painted(screen, "heading", `${ENTRY}text: `)}${said}\n`;
  for (const tool of listed(inner, "tool_calls")) {
    const failed = field(tool, "is_error") === true;
    drawn += `${painted(screen, failed ? "bad" : "active", `${ENTRY}tool ${textOr(tool, "name", "?")}${failed ? " (error)" : ""}: `)}${flattened(JSON.stringify(field(tool, "input") ?? null), TOOL_INPUT_PREVIEW)}\n`
      + `${painted(screen, "muted", `${ENTRY}  → ${flattened(text(tool, "output"), RESULT_PREVIEW)}`)}\n`;
  }
  return `${drawn}\n`;
}

export function transcriptText(screen: Screen, data: unknown): string {
  const heading = sectionHeader(screen, `${textOr(data, "source", "wake")} transcript`, textOr(data, "character", "?"));
  if (field(data, "enabled") === false) return heading + note(screen, "(payload capture is disabled)");
  const entries = listed(data, "entries");
  if (entries.length === 0) return heading + note(screen, "(no transcript entries yet)");
  const stamp = stamper(16);
  return heading + entries.map((entry) => transcriptEntry(screen, entry, stamp)).join("");
}

function subagentBlock(screen: Screen, block: unknown): string {
  const kind = text(block, "type");
  if (kind === "thinking" || kind === "text") {
    const body = text(block, kind).trim();
    if (body === "") return "";
    return (kind === "thinking" ? sigilHeader(screen, SIGIL.thinking, "Thinking", "thinking") : sigilHeader(screen, SIGIL.subagent, "answer", "active")) + processBody(screen, body);
  }
  if (kind === "tool_use") {
    const name = textOr(block, "name", "?");
    const arg = primaryToolArg(field(block, "input"));
    const input = formatToolInput(field(block, "input") ?? null, MAX_TOOL_INPUT);
    return sigilHeader(screen, SIGIL.tool, arg === undefined ? name : `${name} · ${arg}`, "warn") + (input === undefined ? "" : processBody(screen, input));
  }
  if (kind !== "tool_result") return "";
  const failed = field(block, "is_error") === true;
  const content = field(block, "content");
  const body = typeof content === "string" ? content : JSON.stringify(content ?? null);
  return sigilHeader(screen, failed ? SIGIL.error : SIGIL.ok, failed ? "error" : "result", failed ? "bad" : "good") + processBody(screen, formatToolOutput(body));
}

function subagentRun(screen: Screen, entry: unknown, stamp: (stamp: string) => string): string {
  let drawn = `${painted(screen, "muted", `  ${padEnd(stamp(text(entry, "ts")), 14)}`)}${painted(screen, "active", `ask_${textOr(entry, "subagent", "?")}`)}${painted(screen, "thinking", `  ${abbreviateModel(textOr(entry, "model", "?"))}`)}\n`
    + `${painted(screen, "muted", `${ENTRY}${textOr(entry, "parent_tool_use_id", "?")}`)}\n`;
  for (const message of listed(entry, "messages")) drawn += listed(message, "content_blocks").map((block) => subagentBlock(screen, block)).join("");
  const error = field(entry, "error");
  const result = field(entry, "result");
  if (typeof error === "string") drawn += `${painted(screen, "bad", `${ENTRY}failed: `)}${flattened(error, RESULT_PREVIEW)}\n`;
  else if (typeof result === "string") drawn += `${painted(screen, "heading", `${ENTRY}answer: `)}${flattened(result, RESULT_PREVIEW)}\n`;
  return `${drawn}\n`;
}

export function subagentTraceText(screen: Screen, data: unknown): string {
  const heading = sectionHeader(screen, "subagent runs", textOr(data, "character", "?"));
  const entries = listed(data, "entries");
  if (entries.length === 0) {
    const [asked] = listed(data, "requested_ids");
    return heading + note(screen, asked === undefined ? "(no subagent runs recorded yet)" : `(no subagent run with id ${typeof asked === "string" ? asked : "?"} — \`shore trace subagent\` lists what is stored)`);
  }
  const stamp = stamper(16);
  return heading + entries.map((entry) => subagentRun(screen, entry, stamp)).join("");
}

export function wakeLogText(screen: Screen, data: unknown): string {
  const events = listed(data, "events");
  if (events.length === 0) return sectionHeader(screen, "wake events", "") + note(screen, "(no wake events)");
  const stamp = stamper(8);
  const rows = events.map((event) => {
    const kind = textOr(event, "kind", "?");
    return `${painted(screen, "muted", `  ${padEnd(stamp(text(event, "timestamp")), 16)}`)}${painted(screen, EVENT_TONES[kind] ?? "heading", padEnd(kind, 18))}${text(event, "detail")}\n`;
  });
  return `${sectionHeader(screen, "wake events", `${String(events.length)} events`)}${rows.join("")}\n`;
}

function clockTime(stamp: string): string {
  const date = parseTimestamp(stamp);
  if (date === undefined) return Array.from(stamp).slice(0, 8).join("");
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");
}

function errorSection(screen: Screen, title: string, section: unknown, row: (entry: unknown) => string): string {
  const heading = sectionHeader(screen, title, `${String(whole(section, "count"))} total`);
  const recent = field(section, "recent");
  if (!Array.isArray(recent)) return `${heading}\n`;
  const rows = recent.length === 0 ? note(screen, "(none)") : recent.map((entry: unknown) => `${painted(screen, "muted", `  ${clockTime(text(entry, "timestamp"))}  `)}${row(entry)}\n`).join("");
  return `${heading}${rows}\n`;
}

export function errorLogText(screen: Screen, data: unknown): string {
  const errors = errorSection(screen, "Errors", field(data, "errors"), (error) => {
    const context = text(error, "context");
    return `${painted(screen, "bad", padEnd(textOr(error, "error_type", "?"), 12))}${textOr(error, "message", "?")}${context === "" ? "" : painted(screen, "muted", `  ${context}`)}`;
  });
  const fallbacks = errorSection(screen, "Key fallbacks", field(data, "key_fallbacks"), (event) => {
    const to = field(event, "to_key");
    const status = natural(field(event, "status"));
    const target = typeof to === "string" ? to : painted(screen, "bad", "nothing");
    return `${textOr(event, "from_key", "?")} -> ${target}${painted(screen, "muted", `  ${textOr(event, "kind", "?")}`)}${status === undefined ? "" : painted(screen, "muted", ` ${String(status)}`)}${painted(screen, "muted", `  ${textOr(event, "reason", "?")}`)}`;
  });
  return errors + fallbacks;
}

async function show<N extends OperationName>(invocation: Invocation, name: N, args: OperationInput<N>, render: (screen: Screen, data: unknown) => string): Promise<void> {
  const { terminal } = invocation;
  const { connection } = await connect(invocation);
  const data = await connection.operation(name, args, terminal);
  if (flag(invocation, "json")) printJson(terminal, data);
  else terminal.out(render(screenOf(terminal), data));
}

function counted(invocation: Invocation): number {
  return Number(given(invocation, "count"));
}

function number(invocation: Invocation, name: string): number | undefined {
  const value = given(invocation, name);
  return value === undefined ? undefined : Number(value);
}

async function traceCalls(invocation: Invocation): Promise<void> {
  const id = number(invocation, "id");
  await show(invocation, "call_log", {
    ...optional("id", id),
    ...optional("count", id === undefined ? counted(invocation) : undefined),
    ...optional("call_type", given(invocation, "call-type")),
    ...optional("diff", flag(invocation, "diff") || undefined),
    ...optional("against", number(invocation, "against")),
    ...optional("wire", flag(invocation, "wire") || undefined),
  }, callLogText);
}

async function traceSubagent(invocation: Invocation): Promise<void> {
  const id = given(invocation, "id");
  await show(invocation, "subagent_trace", id === undefined ? { count: counted(invocation) } : { ids: [id] }, subagentTraceText);
}

function countOption(help: string): OptionSpec {
  return { long: "count", short: "n", value: "COUNT", default: "20", check: wholeNumber(U32_MAX), help };
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };

export const TRACE: CommandSpec = {
  name: "trace",
  about: "See what the daemon did behind the conversation: model calls, wakes, subagent runs and errors",
  run: async ({ terminal }) => {
    terminal.out(index(screenOf(terminal), "trace", "what the daemon did behind the conversation", [
      ["trace calls", "raw model call payloads"],
      ["trace wakes", "what each wake thought and did"],
      ["trace events", "the wake timeline: fired, dormant, woke"],
      ["trace errors", "errors hit since start, and key fallbacks"],
      ["trace subagent", "stored subagent runs and their tools"],
    ]));
  },
  commands: [
    {
      name: "calls",
      about: "Raw model call payloads. Bare lists recent calls; pass an id to dump that call's full request and response",
      args: [{ name: "ID", optional: true, completes: "calls", check: wholeNumber(ID_LIMIT), help: "Call id to dump (from the bare listing)" }],
      options: [
        countOption("Number of calls to list"),
        { long: "call-type", value: "CALL_TYPE", completes: "call-types", help: "Only calls made for this, such as message, wake or subagent; with an id, show that call only if it was made for this" },
        { long: "diff", requires: "id", help: "Also show what changed since the previous call" },
        { long: "against", value: "ID", requires: "diff", completes: "calls", check: wholeNumber(ID_LIMIT), help: "Compare against this call id instead of the previous one" },
        { long: "wire", requires: "id", help: "Show the raw HTTP request and response bodies in full, untruncated" },
        JSON_OPTION,
      ],
      run: traceCalls,
    },
    {
      name: "wakes",
      about: "The wake transcript: what each wake thought, the tools it called and their results, and the model that served it",
      options: [countOption("Number of entries to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "transcript", { source: "wake", count: counted(invocation) }, transcriptText),
    },
    {
      name: "events",
      about: "The wake timeline: woken, dormant, user back, timeout",
      options: [countOption("Number of events to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "wake_log", { count: counted(invocation) }, wakeLogText),
    },
    {
      name: "errors",
      about: "Errors since the daemon started, and each time a provider moved on from a key to another. A daemon restart clears them",
      options: [countOption("Number of entries to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "error_log", { count: counted(invocation) }, errorLogText),
    },
    {
      name: "subagent",
      about: "Stored subagent runs: the tools each `ask_<name>` call used and what came back. Bare lists recent runs; give a run's id to show that one",
      args: [{ name: "ID", optional: true, completes: "subagent-runs", help: "A run's id, as the listing shows it" }],
      options: [countOption("Number of runs to list"), JSON_OPTION],
      run: traceSubagent,
    },
  ],
};
