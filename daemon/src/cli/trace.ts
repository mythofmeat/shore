import type { OperationInput, OperationName } from "../operations/types.ts";
import { abbreviateModel, formatDurationMs, painted, primaryToolArg, processBody, screenOf, SIGIL, sigilHeader, type Screen } from "./drawing.ts";
import { field, listed, natural, present, signed, text, textOr, whole } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, optional, text as given, U32_MAX, wholeNumber, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson, type Tone } from "./terminal.ts";
import { formatToolInput, formatToolOutput, MAX_TOOL_INPUT } from "./tool_display.ts";
import { formatTime, parseTimestamp } from "./transcript.ts";
import { bytes, count, empty, note, padEnd, section } from "./vocab.ts";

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
  return `${textOr(data, "provider", "?")}:${abbreviateModel(textOr(data, "model", "?"))}`;
}

function tokenCount(value: number): string {
  return value === 0 ? "0" : count(value);
}

function tokens(usage: unknown): string {
  const read = whole(usage, "cache_read_tokens");
  const write = whole(usage, "cache_write_tokens");
  const cache = [...(read > 0 ? [`cache read ${count(read)}`] : []), ...(write > 0 ? [`cache write ${count(write)}`] : [])];
  return [`in ${tokenCount(whole(usage, "input_tokens"))}`, `out ${tokenCount(whole(usage, "output_tokens"))}`, ...cache].join(" · ");
}

function failure(data: unknown): string {
  const error = field(data, "error");
  return typeof error === "string" ? ` · failed: ${error}` : "";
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
  const size = whole(entry, "request_bytes") + whole(entry, "response_bytes");
  return `${painted(screen, "muted", `  #${padEnd(String(signed(entry, "id") ?? 0), 6)}`)}${painted(screen, "active", padEnd(textOr(entry, "call_type", "?"), 18))}${painted(screen, "thinking", served(entry))}\n`
    + `${painted(screen, "muted", `          ${tokens(usage)} · ${formatDurationMs(whole(entry, "duration_ms"))} · ${bytes(size)}${failure(entry)}`)}\n`;
}

function oneCall(screen: Screen, call: unknown): string {
  const usage = field(call, "usage");
  const heading = `${section(screen, "call", textOr(call, "call_id", "?"))}${painted(screen, "muted", `  ${textOr(call, "ts", "?")} · ${served(call)} · ${textOr(call, "call_type", "?")} · ${tokens(usage)} · ${formatDurationMs(whole(call, "duration_ms"))}`)}\n`;
  const request = jsonPayload(payloadBody(field(call, "request")));
  const response = streamPayload(payloadBody(field(call, "response")));
  return `${heading}${painted(screen, "active", "  request:")}\n${cut(request, CALL_BODY_PREVIEW)}\n\n${painted(screen, "active", "  response:")}\n${cut(response, CALL_BODY_PREVIEW)}\n\n${note(screen, "--json prints the whole call, untruncated")}`;
}

function hasWireBody(exchange: unknown): boolean {
  return present(exchange, "request_body") !== undefined || present(exchange, "response_body") !== undefined;
}

function wireExchanges(screen: Screen, wire: unknown): string {
  if (!Array.isArray(wire)) return "";
  if (wire.length === 0) return empty(screen, "no HTTP exchange recorded for this call");
  const drawn = wire.map((exchange: unknown) => {
    const status = natural(field(exchange, "status"));
    const shown = status === undefined ? "no response" : `${String(status)} ${text(exchange, "status_text")}`.trimEnd();
    const bodies = ([["request body", "request_body"], ["response body", "response_body"]] as const).map(([label, key]) => {
      const body = payloadBody(field(exchange, key));
      return body === "" ? "" : `${painted(screen, "active", `  ${label}:`)}\n${body}\n`;
    }).join("");
    return `${painted(screen, "thinking", `  #${String(whole(exchange, "seq"))} ${textOr(exchange, "method", "?")} ${textOr(exchange, "url", "?")}`)}\n`
      + `${painted(screen, "muted", `     → ${shown} · ${formatDurationMs(whole(exchange, "duration_ms"))} · ${bytes(whole(exchange, "request_bytes"))} sent, ${bytes(whole(exchange, "response_bytes"))} received${failure(exchange)}`)}\n${bodies}`;
  }).join("");
  const hint = wire.some(hasWireBody) ? "" : note(screen, "--wire adds the request and response bodies");
  return `\n${section(screen, "HTTP", wire.length === 1 ? "1 exchange" : `${String(wire.length)} exchanges`)}${drawn}${hint}`;
}

function callDiff(screen: Screen, call: unknown, diff: unknown): string {
  const chunks = field(diff, "chunks");
  const sizes = field(diff, "bytes");
  let drawn = section(screen, "call diff", `#${String(signed(diff, "from_call") ?? 0)} → #${String(signed(diff, "to_call") ?? 0)}`)
    + `${painted(screen, "muted", `  ${textOr(call, "ts", "?")} · ${textOr(call, "call_type", "?")} · compared with ${textOr(diff, "source", "?")}`)}\n`
    + `${painted(screen, "muted", `  ${String(whole(chunks, "equal"))} chunks unchanged (${bytes(whole(sizes, "equal"))}) · ${String(whole(chunks, "added"))} added (${bytes(whole(sizes, "added"))}) · ${String(whole(chunks, "removed"))} removed (${bytes(whole(sizes, "removed"))})`)}\n\n`;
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
  return `${drawn}${skipped()}\n${note(screen, "`shore trace calls <id>` shows the call in full; --json prints the diff as JSON")}`;
}

export function callLogText(screen: Screen, data: unknown): string {
  if (field(data, "enabled") === false) return section(screen, "calls") + empty(screen, "call capture is turned off");
  const call = present(data, "call");
  if (call !== undefined) {
    const diff = present(data, "diff");
    return (diff === undefined ? oneCall(screen, call) : callDiff(screen, call, diff)) + wireExchanges(screen, field(data, "wire"));
  }
  const entries = listed(data, "entries");
  if (entries.length === 0) return section(screen, "calls") + empty(screen, "no calls recorded");
  return section(screen, "calls", `${String(entries.length)} ${entries.length === 1 ? "call" : "calls"}`)
    + entries.map((entry) => callRow(screen, entry)).join("")
    + note(screen, "`shore trace calls <id>` shows one in full");
}

function transcriptEntry(screen: Screen, entry: unknown, stamp: (stamp: string) => string): string {
  const inner = field(entry, "entry");
  let drawn = `${painted(screen, "muted", `  ${padEnd(stamp(text(entry, "ts")), 14)}`)}${painted(screen, "active", `${textOr(entry, "call_type", "?")}#${String(whole(entry, "iteration"))}`)}${painted(screen, "thinking", `  ${served(entry)}`)}\n`
    + `${painted(screen, "muted", `${ENTRY}${text(entry, "finish_reason")} · ${tokens(field(entry, "usage"))}`)}\n`;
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
  const heading = section(screen, `${textOr(data, "source", "wake")} transcript`, textOr(data, "character", "?"));
  if (field(data, "enabled") === false) return heading + empty(screen, "call capture is turned off");
  const entries = listed(data, "entries");
  if (entries.length === 0) return heading + empty(screen, "no wakes recorded yet");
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
  const heading = section(screen, "subagent runs", textOr(data, "character", "?"));
  const entries = listed(data, "entries");
  if (entries.length === 0) {
    const [asked] = listed(data, "requested_ids");
    return heading + empty(screen, asked === undefined ? "no subagent runs recorded yet" : `no subagent run with id ${typeof asked === "string" ? asked : "?"}; \`shore trace subagent\` lists them`);
  }
  const stamp = stamper(16);
  return heading + entries.map((entry) => subagentRun(screen, entry, stamp)).join("");
}

export function wakeLogText(screen: Screen, data: unknown): string {
  const events = listed(data, "events");
  if (events.length === 0) return section(screen, "wake events") + empty(screen, "no wake events");
  const stamp = stamper(8);
  const rows = events.map((event) => {
    const kind = textOr(event, "kind", "?");
    return `${painted(screen, "muted", `  ${padEnd(stamp(text(event, "timestamp")), 16)}`)}${painted(screen, EVENT_TONES[kind] ?? "heading", padEnd(kind, 18))}${text(event, "detail")}\n`;
  });
  return `${section(screen, "wake events", events.length === 1 ? "1 event" : `${String(events.length)} events`)}${rows.join("")}`;
}

function clockTime(stamp: string): string {
  const date = parseTimestamp(stamp);
  if (date === undefined) return Array.from(stamp).slice(0, 8).join("");
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");
}

function errorSection(screen: Screen, title: string, part: unknown, row: (entry: unknown) => string): string {
  const heading = section(screen, title, `${String(whole(part, "count"))} total`);
  const recent = listed(part, "recent");
  const rows = recent.length === 0 ? empty(screen, "none") : recent.map((entry: unknown) => `${painted(screen, "muted", `  ${clockTime(text(entry, "timestamp"))}  `)}${row(entry)}\n`).join("");
  return `${heading}${rows}`;
}

export function errorLogText(screen: Screen, data: unknown): string {
  const errors = errorSection(screen, "errors", field(data, "errors"), (error) => {
    const context = text(error, "context");
    return `${painted(screen, "bad", padEnd(textOr(error, "error_type", "?"), 12))}${textOr(error, "message", "?")}${context === "" ? "" : painted(screen, "muted", `  ${context}`)}`;
  });
  const fallbacks = errorSection(screen, "key fallbacks", field(data, "key_fallbacks"), (event) => {
    const to = field(event, "to_key");
    const status = natural(field(event, "status"));
    const target = typeof to === "string" ? to : painted(screen, "bad", "nothing");
    return `${textOr(event, "provider", "?")}: ${textOr(event, "from_key", "?")} → ${target}${painted(screen, "muted", `  ${textOr(event, "kind", "?")}`)}${status === undefined ? "" : painted(screen, "muted", ` ${String(status)}`)}${painted(screen, "muted", `  ${textOr(event, "reason", "?")}`)}`;
  });
  return `${errors}\n${fallbacks}`;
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
  about: "Show model calls, wakes, subagent runs and errors",
  commands: [
    {
      name: "calls",
      about: "List recent model calls, or show one call's request and response",
      examples: ["shore trace calls", "shore trace calls 42 --diff"],
      args: [{ name: "ID", optional: true, completes: "calls", check: wholeNumber(ID_LIMIT), help: "The call to show, by its number in the list" }],
      options: [
        countOption("How many calls to list"),
        { long: "call-type", value: "CALL_TYPE", completes: "call-types", help: "Only calls made for this, such as message, wake or subagent" },
        { long: "diff", requires: "id", help: "Also show what changed since the call before it" },
        { long: "against", value: "ID", requires: "diff", completes: "calls", check: wholeNumber(ID_LIMIT), help: "With --diff, compare with this call instead" },
        { long: "wire", requires: "id", help: "Also show the HTTP request and response bodies, untruncated" },
        JSON_OPTION,
      ],
      run: traceCalls,
    },
    {
      name: "wakes",
      about: "Show what each wake thought and did, and the model it ran on",
      options: [countOption("How many entries to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "transcript", { source: "wake", count: counted(invocation) }, transcriptText),
    },
    {
      name: "events",
      about: "Show when the character woke, went dormant, or saw you come back",
      options: [countOption("How many events to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "wake_log", { count: counted(invocation) }, wakeLogText),
    },
    {
      name: "errors",
      about: "Show errors, and each time a provider moved on to another key",
      more: "These are kept from when the daemon started; restarting it clears them.",
      options: [countOption("How many entries to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "error_log", { count: counted(invocation) }, errorLogText),
    },
    {
      name: "subagent",
      about: "List recent subagent runs, or show one's tools and answer",
      args: [{ name: "ID", optional: true, completes: "subagent-runs", help: "The run to show, by its id in the list" }],
      options: [countOption("How many runs to list"), JSON_OPTION],
      run: traceSubagent,
    },
  ],
};
