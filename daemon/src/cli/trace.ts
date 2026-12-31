import type { OperationInput, OperationName } from "../operations/types.ts";
import { abbreviateModel, formatDurationMs, painted, screenOf, type Screen } from "./drawing.ts";
import { field, listed, natural, present, signed, text, textOr, whole } from "./fields.ts";
import { connect } from "./session.ts";
import { flag, optional, text as given, U32_MAX, wholeNumber, type CommandSpec, type Invocation, type OptionSpec } from "./spec.ts";
import { printJson } from "./terminal.ts";
import { parseTimestamp } from "./transcript.ts";
import { bytes, count, empty, note, padEnd, section } from "./vocab.ts";

const CALL_BODY_PREVIEW = 4000;
const DIFF_CHUNK_PREVIEW = 1200;
const ID_LIMIT = Number.MAX_SAFE_INTEGER;
const DIFF_FILLER = /^[,[\] \n]*$/;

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
  return `${heading}${painted(screen, "active", "  request:")}\n${cut(request, CALL_BODY_PREVIEW)}\n\n${painted(screen, "active", "  response:")}\n${cut(response, CALL_BODY_PREVIEW)}\n\n${note(screen, "pass --json for full untruncated payload")}`;
}

function hasWireBody(exchange: unknown): boolean {
  return present(exchange, "request_body") !== undefined || present(exchange, "response_body") !== undefined;
}

function wireExchanges(screen: Screen, wire: unknown): string {
  if (!Array.isArray(wire)) return "";
  if (wire.length === 0) return empty(screen, "no HTTP exchanges recorded for this call");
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
  const hint = wire.some(hasWireBody) ? "" : note(screen, "pass --wire to include request and response bodies");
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
  return `${drawn}${skipped()}\n${note(screen, "Run `shore trace calls <id>` for full call details, or pass --json for raw diff")}`;
}

export function callLogText(screen: Screen, data: unknown): string {
  if (field(data, "enabled") === false) return section(screen, "calls") + empty(screen, "call capture is disabled");
  const call = present(data, "call");
  if (call !== undefined) {
    const diff = present(data, "diff");
    return (diff === undefined ? oneCall(screen, call) : callDiff(screen, call, diff)) + wireExchanges(screen, field(data, "wire"));
  }
  const entries = listed(data, "entries");
  if (entries.length === 0) return section(screen, "calls") + empty(screen, "no calls recorded");
  return section(screen, "calls", `${String(entries.length)} ${entries.length === 1 ? "call" : "calls"}`)
    + entries.map((entry) => callRow(screen, entry)).join("")
    + note(screen, "Run `shore trace calls <id>` for full call details");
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
    const target = typeof to === "string" ? to : painted(screen, "bad", "none");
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

function countOption(help: string): OptionSpec {
  return { long: "count", short: "n", value: "COUNT", default: "20", check: wholeNumber(U32_MAX), help };
}

const JSON_OPTION: OptionSpec = { long: "json", help: "Output raw JSON" };

export const TRACE: CommandSpec = {
  name: "trace",
  about: "Inspect recent model calls and daemon errors",
  commands: [
    {
      name: "calls",
      about: "List recent model calls or inspect a single call's request and response",
      examples: ["shore trace calls", "shore trace calls 42 --diff"],
      args: [{ name: "ID", optional: true, completes: "calls", check: wholeNumber(ID_LIMIT), help: "Call ID to inspect" }],
      options: [
        countOption("Maximum number of calls to list"),
        { long: "call-type", value: "CALL_TYPE", completes: "call-types", help: "Filter by call type, e.g. message, wake, or compaction" },
        { long: "diff", requires: "id", help: "Show diff against the previous call" },
        { long: "against", value: "ID", requires: "diff", completes: "calls", check: wholeNumber(ID_LIMIT), help: "Compare against a specific call ID instead of the previous call (requires --diff)" },
        { long: "wire", requires: "id", help: "Include untruncated HTTP request and response bodies" },
        JSON_OPTION,
      ],
      run: traceCalls,
    },
    {
      name: "errors",
      about: "Show recently failed replies and wakes, and credential failover events",
      more: "Stored in memory since daemon startup; cleared on restart.",
      options: [countOption("Maximum number of entries to show"), JSON_OPTION],
      run: (invocation) => show(invocation, "error_log", { count: counted(invocation) }, errorLogText),
    },
  ],
};
