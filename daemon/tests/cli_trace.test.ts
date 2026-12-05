import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup } from "../src/cli/completion.ts";
import { renderHelp } from "../src/cli/help.ts";
import { subcommand, type CommandSpec, type Path } from "../src/cli/spec.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { callLogText, errorLogText, subagentTraceText, transcriptText, wakeLogText } from "../src/cli/trace.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 60 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 60 };
const ESC = String.fromCharCode(27);
const TONES = { muted: 8, heading: 15, active: 14, good: 10, warn: 11, bad: 9, thinking: 13 } as const;
const USAGE = { input_tokens: 10, output_tokens: 4, cache_read_tokens: 7, cache_write_tokens: 1 };

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function sent(daemon: StandIn): unknown[][] {
  return daemon.calls.map((call): unknown[] => [call.name, call.body]);
}

function toned(tone: keyof typeof TONES, text: string): string {
  return `${ESC}[38;5;${String(TONES[tone])}m${text}${ESC}[0m`;
}

function pathTo(root: CommandSpec, name: string): Path {
  const found = subcommand(root, name);
  if (found === undefined) throw new Error(`no command ${name}`);
  return [root, found];
}

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function lines(text: string): string[] {
  return shown(text).filter((line) => line !== "");
}

function under(heading: string, text: string): string[] {
  const [first, ...rest] = lines(text);
  expect(first).toBe(`── ${heading}`);
  return rest;
}

function summary(id: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, call_id: `c_${String(id)}`, ts: "2026-11-20T09:00:00Z", call_type: "message", character: "ada", model: "claude-opus-4-20250514", provider: "anthropic",
    finish_reason: "end_turn", usage: USAGE, duration_ms: 1200, request_bytes: 1000, response_bytes: 24, error: null, ...more,
  };
}

function oneCall(request: unknown, response: unknown): Record<string, unknown> {
  return { call_id: "c_7", ts: "2026-11-20T09:00:00Z", provider: "anthropic", model: "claude-opus-4-20250514", call_type: "message", duration_ms: 1200, usage: USAGE, request, response };
}

function exchange(seq: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return { seq, method: "POST", url: "https://api.anthropic.com/v1/messages", status: 200, status_text: "OK", duration_ms: 900, request_bytes: 512, response_bytes: 2048, error: null, ...more };
}

function wire(exchanges: readonly unknown[]): string[] {
  const all = shown(callLogText(PLAIN, { enabled: true, call: oneCall("", ""), wire: exchanges }));
  return all.slice(all.findIndex((line) => line.startsWith("── HTTP")));
}

function diff(entries: readonly unknown[]): Record<string, unknown> {
  return {
    enabled: true,
    call: { ts: "2026-11-20T09:00:00Z", call_type: "message" },
    diff: { from_call: 3, to_call: 5, source: "wire", chunks: { equal: 4, added: 2, removed: 1 }, bytes: { equal: 100, added: 20, removed: 3 }, entries },
    wire: null,
  };
}

function round(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1, ts: "dawn", source: "wake", character: "ada", call_type: "wake", iteration: 2, provider: "anthropic", model: "fixture", finish_reason: "end_turn", usage: USAGE,
    entry: { reasoning: ["Check the lamp."], text: "The lamp is lit.", tool_calls: [] }, ...more,
  };
}

describe("the call log", () => {
  test("lists each call with its tokens, time and size", async () => {
    const daemon = answering(() => ({ enabled: true, entries: [summary(7, { error: "overloaded" })] }));
    const ran = await daemon.run(["trace", "calls"]);
    expect(under("calls · 1 call", ran.stdout)).toEqual([
      "#7 message anthropic:claude-opus-4",
      "in 10 · out 4 · cache read 7 · cache write 1 · 1.2s · 1.0 KB · failed: overloaded",
      "`shore trace calls <id>` shows one in full",
    ]);
    expect(sent(daemon)).toEqual([["call_log", { count: 20 }]]);
  });

  test("lists each call, or says there are none, or that capture is off", () => {
    expect(shown(callLogText(PLAIN, { enabled: true, entries: [summary(7)] }))).toEqual([
      "── calls · 1 call",
      "#7 message anthropic:claude-opus-4",
      "in 10 · out 4 · cache read 7 · cache write 1 · 1.2s · 1.0 KB",
      "`shore trace calls <id>` shows one in full",
    ]);
    expect(shown(callLogText(PLAIN, { enabled: true, entries: [summary(7), summary(8)] }))[0]).toBe("── calls · 2 calls");
    expect(shown(callLogText(PLAIN, { enabled: true, entries: [] }))).toEqual(["── calls", "(no calls recorded)"]);
    expect(shown(callLogText(PLAIN, { enabled: false, entries: [summary(7)] }))).toEqual(["── calls", "(call capture is turned off)"]);
  });

  test("each part of a call's row has its own tone", () => {
    const drawn = callLogText(COLOURED, { enabled: true, entries: [summary(7)] });
    expect(drawn).toContain(toned("muted", "  #7     "));
    expect(drawn).toContain(toned("active", `message${" ".repeat(11)}`));
    expect(drawn).toContain(toned("thinking", "anthropic:claude-opus-4"));
  });

  test("a call missing its type, provider and model shows question marks", () => {
    expect(shown(callLogText(PLAIN, { entries: [{ id: 3, usage: {} }] })).slice(1, 3)).toEqual(["#3 ? ?:?", "in 0 · out 0 · 0ms · 0 B"]);
    expect(shown(callLogText(PLAIN, { entries: [{}] }))[1]).toBe("#0 ? ?:?");
  });
});

describe("one call", () => {
  test("shows its request as JSON, and its streamed response with the deltas joined", () => {
    const response = [
      { type: "text", text: "Hel" },
      { type: "text", text: "lo" },
      { type: "thinking", text: "hm" },
      { type: "reasoning_content", reasoning: "a" },
      { type: "reasoning_content", reasoning: "b" },
      { type: "message_stop" },
    ].map((event) => JSON.stringify(event)).join("\n");
    expect(shown(callLogText(PLAIN, { enabled: true, call: oneCall("{\"model\":\"opus\",\"stream\":true}", response), diff: null, wire: [] }))).toEqual([
      "── call · c_7",
      "2026-11-20T09:00:00Z · anthropic:claude-opus-4 · message · in 10 · out 4 · cache read 7 · cache write 1 · 1.2s",
      "request:",
      "{",
      "\"model\": \"opus\",",
      "\"stream\": true",
      "}",
      "",
      "response:",
      "{",
      "\"type\": \"text\",",
      "\"text\": \"Hello\"",
      "}",
      "{",
      "\"type\": \"thinking\",",
      "\"text\": \"hm\"",
      "}",
      "{",
      "\"type\": \"reasoning_content\",",
      "\"reasoning\": \"ab\"",
      "}",
      "{",
      "\"type\": \"message_stop\"",
      "}",
      "",
      "--json prints the whole call, untruncated",
      "(no HTTP exchange recorded for this call)",
    ]);
  });

  test("deltas join only with the same kind of event, and only when both carry text", () => {
    const response = [
      { type: "text", text: "a" },
      { type: "thinking", text: "b" },
      { type: "thinking", text: "c" },
      { type: "text", text: 1 },
      { type: "text", text: "d" },
      { type: "message_stop" },
      { type: "message_stop" },
      7,
    ].map((event) => JSON.stringify(event)).join("\n");
    const drawn = callLogText(PLAIN, { call: oneCall("", response) });
    const body = drawn.slice(drawn.indexOf("response:") + "response:\n".length, drawn.indexOf("\n\n", drawn.indexOf("response:")));
    expect(body.split("\n").filter((line) => line.startsWith("  \"text\"") || line.startsWith("  \"type\"") || line === "7")).toEqual([
      "  \"type\": \"text\",", "  \"text\": \"a\"",
      "  \"type\": \"thinking\",", "  \"text\": \"bc\"",
      "  \"type\": \"text\",", "  \"text\": 1",
      "  \"type\": \"text\",", "  \"text\": \"d\"",
      "  \"type\": \"message_stop\"",
      "  \"type\": \"message_stop\"",
      "7",
    ]);
  });

  test("a payload that is not JSON is shown as it is, and a long one is cut short", () => {
    const all = shown(callLogText(PLAIN, { enabled: true, call: oneCall("x".repeat(4100), "not json"), wire: null }));
    expect(all[3]).toBe(`${"x".repeat(4000)}… (+100 chars)`);
    expect(all.slice(5, 8)).toEqual(["response:", "not json", ""]);
    const partial = shown(callLogText(PLAIN, { call: oneCall("", "{\"a\":1}\n{\"b\":") }));
    expect(partial[6]).toBe("{\"a\":1}");
  });

  test("a response of one event is shown pretty, and one of only blank lines as it is", () => {
    expect(shown(callLogText(PLAIN, { call: oneCall("", "{\"type\":\"message_stop\"}") })).slice(5, 9)).toEqual(["response:", "{", "\"type\": \"message_stop\"", "}"]);
    const drawn = callLogText(PLAIN, { call: oneCall("", "\n\n") });
    expect(drawn.slice(drawn.indexOf("response:"), drawn.indexOf("  --json"))).toBe("response:\n\n\n\n\n");
  });

  test("a payload stored as JSON is shown pretty, and a missing one as nothing", () => {
    const all = shown(callLogText(PLAIN, { call: oneCall({ model: "opus" }, null) }));
    expect(all.slice(2, 9)).toEqual(["request:", "{", "\"model\": \"opus\"", "}", "", "response:", ""]);
  });
});

describe("the wire exchanges", () => {
  test("show their bodies, or say how to get them", () => {
    expect(wire([exchange(1, { request_body: "{\"a\":1}" }), exchange(2, { status: null, status_text: null, error: "connection reset" })])).toEqual([
      "── HTTP · 2 exchanges",
      "#1 POST https://api.anthropic.com/v1/messages",
      "→ 200 OK · 900ms · 512 B sent, 2.0 KB received",
      "request body:",
      "{\"a\":1}",
      "#2 POST https://api.anthropic.com/v1/messages",
      "→ no response · 900ms · 512 B sent, 2.0 KB received · failed: connection reset",
    ]);
    expect(wire([exchange(1, { response_body: { ok: true } })])).toEqual([
      "── HTTP · 1 exchange",
      "#1 POST https://api.anthropic.com/v1/messages",
      "→ 200 OK · 900ms · 512 B sent, 2.0 KB received",
      "response body:",
      "{",
      "\"ok\": true",
      "}",
    ]);
    expect(wire([exchange(1)])).toEqual([
      "── HTTP · 1 exchange",
      "#1 POST https://api.anthropic.com/v1/messages",
      "→ 200 OK · 900ms · 512 B sent, 2.0 KB received",
      "--wire adds the request and response bodies",
    ]);
  });

  test("an exchange missing its details shows question marks and zeros", () => {
    expect(wire([{ status: 200.5 }]).slice(1, 3)).toEqual(["#0 ? ?", "→ no response · 0ms · 0 B sent, 0 B received"]);
  });
});

describe("a call diff", () => {
  test("shows what was added and removed, and counts the unchanged chunks between", () => {
    const equal = (text: string): Record<string, unknown> => ({ op: "equal", text });
    expect(shown(callLogText(PLAIN, diff([equal("a"), equal("b"), { op: "added", text: "line one\nline two" }, { op: "added", text: " ,\n]" }, { op: "removed", text: "old" }, equal("c"), equal("d")])))).toEqual([
      "── call diff · #3 → #5",
      "2026-11-20T09:00:00Z · message · compared with wire",
      "4 chunks unchanged (100 B) · 2 added (20 B) · 1 removed (3 B)",
      "",
      "… 2 unchanged",
      "+ line one line two",
      "- old",
      "… 2 unchanged",
      "",
      "`shore trace calls <id>` shows the call in full; --json prints the diff as JSON",
    ]);
    expect(shown(callLogText(PLAIN, diff([{ op: "removed", text: "x".repeat(1300) }])))[4]).toBe(`- ${"x".repeat(1200)}… (+100 chars)`);
    expect(shown(callLogText(PLAIN, diff([{ op: "added", text: "new" }]))).slice(4)).toEqual(["+ new", "", "`shore trace calls <id>` shows the call in full; --json prints the diff as JSON"]);
  });

  test("an entry without an op counts as unchanged, and additions and removals have their tones", () => {
    expect(shown(callLogText(PLAIN, diff([{ text: "a" }, { op: "added", text: "b" }]))).slice(4, 6)).toEqual(["… 1 unchanged", "+ b"]);
    const drawn = callLogText(COLOURED, diff([{ op: "added", text: "b" }, { op: "removed", text: "c" }]));
    expect(drawn).toContain(toned("good", "  + b"));
    expect(drawn).toContain(toned("bad", "  - c"));
    const bare = shown(callLogText(PLAIN, { call: {}, diff: {} }));
    expect(bare.slice(0, 3)).toEqual(["── call diff · #0 → #0", "? · ? · compared with ?", "0 chunks unchanged (0 B) · 0 added (0 B) · 0 removed (0 B)"]);
  });

  test("trace calls passes the id, the diff, the call it is against, and --wire on", async () => {
    const daemon = answering(() => ({ enabled: true, entries: [] }));
    for (const argv of [["trace", "calls", "5"], ["trace", "calls", "5", "--diff", "--against", "3"], ["trace", "calls", "5", "--wire"], ["trace", "calls", "-n", "3", "--call-type", "wake"], ["trace", "calls", "5", "--diff"]]) {
      expect((await daemon.run(argv)).code).toBe(0);
    }
    expect(sent(daemon).map(([, args]) => args)).toEqual([{ id: 5 }, { id: 5, diff: true, against: 3 }, { id: 5, wire: true }, { count: 3, call_type: "wake" }, { id: 5, diff: true }]);
  });

  test("--diff and --wire need an id, and --against needs --diff", async () => {
    const daemon = answering(() => ({ enabled: true, entries: [] }));
    for (const argv of [["trace", "calls", "--diff"], ["trace", "calls", "--wire"], ["trace", "calls", "5", "--against", "3"]]) expect((await daemon.run(argv)).code).toBe(2);
    expect(daemon.calls).toEqual([]);
  });
});

describe("the wake transcript", () => {
  test("shows each round, or says there is none, or that capture is off", async () => {
    const daemon = answering(() => ({ source: "wake", character: "ada", enabled: true, entries: [round()] }));
    const ran = await daemon.run(["trace", "wakes", "-n", "3"]);
    expect(under("wake transcript · ada", ran.stdout)).toEqual([
      "dawn wake#2 anthropic:fixture",
      "end_turn · in 10 · out 4 · cache read 7 · cache write 1",
      "reasoning: Check the lamp.",
      "text: The lamp is lit.",
    ]);
    expect(sent(daemon)).toEqual([["transcript", { source: "wake", count: 3 }]]);
    expect(under("wake transcript · ada", transcriptText(PLAIN, { source: "wake", character: "ada", enabled: true, entries: [] }))).toEqual(["(no wakes recorded yet)"]);
    expect(under("wake transcript · ada", transcriptText(PLAIN, { source: "wake", character: "ada", enabled: false, entries: [] }))).toEqual(["(call capture is turned off)"]);
    expect(transcriptText(COLOURED, { entries: [round()] })).toContain(toned("muted", `  ${"dawn".padEnd(14)}`));
    expect(lines(transcriptText(PLAIN, { entries: [round({ ts: "sometime in the afternoon" })] }))[1]).toBe("sometime in the wake#2 anthropic:fixture");
  });

  test("a round's tool calls show what went in and what came out, errors in their own tone", () => {
    const tools = [{ name: "read", input: { path: "a.md" }, output: "line one\nline two" }, { name: "bash", input: "x".repeat(250), output: "boom", is_error: true }, {}, { name: "edit", input: "y".repeat(198), output: "z".repeat(650) }];
    const entry = round({ ts: "2026-11-20T09:00:00Z", entry: { reasoning: ["  ", 3], text: "  ", tool_calls: tools } });
    expect(lines(transcriptText(PLAIN, { entries: [entry, round({ ts: "2026-11-21T09:00:00Z" })] })).slice(0, 9)).toEqual([
      "── wake transcript · ?",
      `${new Date("2026-11-20T09:00:00Z").getHours() < 10 ? "0" : ""}${String(new Date("2026-11-20T09:00:00Z").getHours())}:00 wake#2 anthropic:fixture`,
      "end_turn · in 10 · out 4 · cache read 7 · cache write 1",
      "reasoning:",
      "tool read: {\"path\":\"a.md\"}",
      "→ line one line two",
      `tool bash (error): "${"x".repeat(199)}… (+52 chars)`,
      "→ boom",
      "tool ?: null",
    ]);
    expect(lines(transcriptText(PLAIN, { entries: [entry] })).slice(10, 12)).toEqual([`tool edit: "${"y".repeat(198)}"`, `→ ${"z".repeat(600)}… (+50 chars)`]);
    const drawn = transcriptText(COLOURED, { entries: [entry] });
    expect(drawn).toContain(toned("bad", `${" ".repeat(16)}tool bash (error): `));
    expect(drawn).toContain(toned("active", `${" ".repeat(16)}tool read: `));
    expect(lines(transcriptText(PLAIN, { entries: [entry, round({ ts: "2026-11-21T09:00:00Z" })] }))[12]).toContain("Nov 21 · ");
  });
});

describe("stored subagent runs", () => {
  test("are listed, or said to be missing", async () => {
    const daemon = answering(() => ({ character: "ada", entries: [] }));
    expect(under("subagent runs · ada", (await daemon.run(["trace", "subagent"])).stdout)).toEqual(["(no subagent runs recorded yet)"]);
    await daemon.run(["trace", "subagent", "tu_9"]);
    expect(sent(daemon)).toEqual([["subagent_trace", { count: 20 }], ["subagent_trace", { ids: ["tu_9"] }]]);
    expect(under("subagent runs · ada", subagentTraceText(PLAIN, { character: "ada", entries: [], requested_ids: ["tu_9"] }))).toEqual(["(no subagent run with id tu_9; `shore trace subagent` lists them)"]);
    expect(under("subagent runs · ?", subagentTraceText(PLAIN, { entries: [], requested_ids: [9] }))).toEqual(["(no subagent run with id ?; `shore trace subagent` lists them)"]);
  });

  test("a run shows what it thought, called and answered", () => {
    const run = {
      ts: "not-a-time", subagent: "librarian", model: "claude-haiku-4-5-20251001", parent_tool_use_id: "tu_1",
      messages: [
        { content_blocks: [
          { type: "thinking", thinking: "Let me look." },
          { type: "thinking", thinking: "  " },
          { type: "tool_use", name: "search", input: { query: "ttl" } },
          { type: "tool_result", content: "3 hits", is_error: false },
          { type: "tool_result", content: "boom", is_error: true },
          { type: "text", text: "Found it." },
          { type: "text", text: "" },
          { type: "image" },
        ] },
        { role: "user" },
      ],
      result: "Found it.",
    };
    expect(shown(subagentTraceText(PLAIN, { character: "ada", entries: [run] }))).toEqual([
      "── subagent runs · ada",
      "not-a-time ask_librarian claude-haiku-4-5",
      "tu_1",
      "│ ◌ Thinking",
      "│ Let me look.",
      "│ → search · ttl",
      "│ query: ttl",
      "│ ✓ result",
      "│ 3 hits",
      "│ ✗ error",
      "│ boom",
      "│ » answer",
      "│ Found it.",
      "answer: Found it.",
      "",
    ]);
  });

  test("a failed run says so instead of answering, and a tool without input or text content still shows", () => {
    const run = { messages: [{ content_blocks: [{ type: "tool_use", name: "list" }, { type: "tool_result", content: { hits: 2 } }] }], error: "line one\nline two", result: "ignored" };
    const all = shown(subagentTraceText(PLAIN, { entries: [run] }));
    expect(all.slice(1, 3)).toEqual([" ask_? ?".trim(), "?"]);
    expect(all.slice(3, 7)).toEqual(["│ → list", "│ null", "│ ✓ result", "│ hits: 2"]);
    expect(all.at(-2)).toBe("failed: line one line two");
    const coloured = subagentTraceText(COLOURED, { entries: [run, { ts: "dawn", messages: [{ content_blocks: [{ type: "tool_result", content: "boom", is_error: true }] }] }] });
    expect(coloured).toContain(toned("bad", `${" ".repeat(16)}failed: `));
    expect(coloured).toContain(toned("bad", "✗ error"));
    expect(coloured).toContain(toned("good", "✓ result"));
    expect(coloured).toContain(toned("muted", `  ${"dawn".padEnd(14)}`));
    const long = shown(subagentTraceText(PLAIN, { entries: [{ ts: "sometime in the afternoon", result: "y".repeat(650) }] }));
    expect([long[1], long.at(-2)]).toEqual(["sometime in the ask_? ?", `answer: ${"y".repeat(600)}… (+50 chars)`]);
    expect(shown(subagentTraceText(PLAIN, { entries: [{ subagent: "a", parent_tool_use_id: "t", model: "m", messages: [] }] })).slice(-2)).toEqual(["t", ""]);
  });
});

describe("the wake events", () => {
  test("are listed with how many there are", async () => {
    const daemon = answering(() => ({ events: [{ timestamp: "dawn", kind: "tick_fired", detail: "lamp is due" }, { timestamp: "noon", kind: "message_sent", detail: "said hello" }] }));
    const ran = await daemon.run(["trace", "events", "-n", "2"]);
    expect(under("wake events · 2 events", ran.stdout)).toEqual(["dawn tick_fired lamp is due", "noon message_sent said hello"]);
    expect(sent(daemon)).toEqual([["wake_log", { count: 2 }]]);
    expect(under("wake events", wakeLogText(PLAIN, { events: [] }))).toEqual(["(no wake events)"]);
  });

  test("each kind of wake event is shown in its own colour", () => {
    const kinds = [["tick_fired", "active"], ["message_sent", "good"], ["wake", "good"], ["recap_written", "good"], ["message_skipped", "muted"], ["tool_use", "active"], ["dormant", "bad"], ["call_failed", "bad"], ["recap_missing", "warn"], ["budget_paused", "warn"], ["dormant_ping", "heading"]] as const;
    const drawn = wakeLogText(COLOURED, { events: kinds.map(([kind]) => ({ timestamp: "2026-11-17T09:00:00Z", kind, detail: "d" })) });
    for (const [kind, tone] of kinds) expect(drawn).toContain(toned(tone, kind.padEnd(18)));
    expect(wakeLogText(COLOURED, { events: [{ timestamp: "dawn", kind: "wake" }] })).toContain(toned("muted", `  ${"dawn".padEnd(16)}`));
  });

  test("a time that can't be read is cut to eight characters, and a kind left out is a question mark", () => {
    expect(under("wake events · 1 event", wakeLogText(PLAIN, { events: [{ timestamp: "yesterday evening" }] }))).toEqual(["yesterda ?"]);
  });
});

describe("the error log", () => {
  const LOG = {
    errors: { count: 3, recent: [{ timestamp: "2026-11-01T09:30:05Z", error_type: "provider", message: "overloaded", context: "turn 4" }] },
    key_fallbacks: { count: 1, recent: [{ timestamp: "2026-11-01T09:31:00Z", provider: "anthropic", model: "opus", character: "ada", from_key: "main", to_key: "spare", kind: "rate_limit", status: 429, reason: "too many requests" }] },
  };

  test("lists errors and key fallbacks, with how many there were of each", async () => {
    const daemon = answering(() => LOG);
    const all = lines((await daemon.run(["trace", "errors", "-n", "5"])).stdout);
    expect(all).toHaveLength(4);
    expect(all[0]).toBe("── errors · 3 total");
    expect(all[1]?.endsWith(" provider overloaded turn 4")).toBe(true);
    expect(all[2]).toBe("── key fallbacks · 1 total");
    expect(all[3]?.endsWith(" anthropic: main → spare rate_limit 429 too many requests")).toBe(true);
    expect(sent(daemon)).toEqual([["error_log", { count: 5 }]]);
  });

  test("each entry shows its local time, and an empty section says none", () => {
    const at = new Date("2026-11-01T09:30:05Z");
    const clock = [at.getHours(), at.getMinutes(), at.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":");
    expect(lines(errorLogText(PLAIN, LOG))[1]).toBe(`${clock} provider overloaded turn 4`);
    expect(shown(errorLogText(PLAIN, { errors: { count: 0, recent: [] }, key_fallbacks: { count: 0 } }))).toEqual(["── errors · 0 total", "(none)", "", "── key fallbacks · 0 total", "(none)"]);
  });

  test("a fallback that went nowhere says so, and parts left out show as question marks", () => {
    const data = { errors: { recent: [{ timestamp: "late in the day" }] }, key_fallbacks: { recent: [{ timestamp: "x", status: 4.5 }, { from_key: "main", kind: "auth", reason: "revoked" }] } };
    expect(lines(errorLogText(PLAIN, data))).toEqual(["── errors · 0 total", "late in ? ?", "── key fallbacks · 0 total", "x ?: ? → nothing ? ?", "?: main → nothing auth revoked"]);
    const drawn = errorLogText(COLOURED, data);
    expect(drawn).toContain(toned("bad", "nothing"));
    expect(drawn).toContain(toned("bad", "?".padEnd(12)));
    expect(drawn).not.toContain(toned("muted", "  "));
  });
});

describe("trace on its own", () => {
  test("prints its help, which lists what each trace shows, without asking the daemon", async () => {
    const daemon = answering(() => ({}));
    const ran = await daemon.run(["trace"]);
    expect([ran.code, ran.stdout]).toEqual([0, renderHelp(pathTo(ROOT, "trace"), {})]);
    expect(daemon.calls).toEqual([]);
  });

  test("--json prints what the daemon sent, for every trace", async () => {
    const answers: Readonly<Record<string, unknown>> = {
      call_log: { enabled: true, entries: [] },
      transcript: { source: "wake", enabled: true, entries: [] },
      wake_log: { events: [] },
      error_log: { errors: { count: 0, recent: [] }, key_fallbacks: { count: 0, recent: [] } },
      subagent_trace: { character: "ada", entries: [] },
    };
    const daemon = answering((call) => answers[call.name]);
    for (const [name, argv] of [["call_log", ["trace", "calls"]], ["transcript", ["trace", "wakes"]], ["wake_log", ["trace", "events"]], ["error_log", ["trace", "errors"]], ["subagent_trace", ["trace", "subagent"]]] as const) {
      const ran = await daemon.run([...argv, "--json"]);
      expect([ran.code, JSON.parse(ran.stdout)]).toEqual([0, answers[name]]);
    }
  });
});

describe("completing trace command lines", () => {
  test("the daemon supplies recent calls and subagent runs", async () => {
    const daemon = answering((call) => (call.name === "call_log"
      ? { enabled: true, entries: [summary(7, { model: "opus", ts: "2026-11-10T01:00:00Z" }), summary(8, { call_type: null, model: null, ts: "2026-11-10T02:00:00Z" })] }
      : { character: "ada", entries: [{ ts: "2026-11-10T02:00:00Z", subagent: "memory", parent_tool_use_id: "toolu_1", model: "haiku", messages: [] }] }));
    const lookup = daemonLookup(captured(daemon.env));
    const none = { given: new Map<string, string>() };
    expect(await lookup("calls", none)).toEqual([{ value: "7", help: "message · opus · 2026-11-10T01:00:00Z" }, { value: "8", help: "2026-11-10T02:00:00Z" }]);
    expect(await lookup("subagent-runs", none)).toEqual([{ value: "toolu_1", help: "memory · 2026-11-10T02:00:00Z" }]);
    expect(sent(daemon)).toEqual([["call_log", { count: 20 }], ["subagent_trace", { count: 10 }]]);
  });

  test("a single call offers nothing", async () => {
    const daemon = answering(() => ({ enabled: true, call: { ...summary(7), request: null, response: null }, wire: [] }));
    expect(await daemonLookup(captured(daemon.env))("calls", { given: new Map() })).toEqual([]);
  });

  test("each position offers the values it accepts", async () => {
    const offered = async (input: string): Promise<string[]> => {
      const parts = input.split(" ");
      const current = parts.pop() ?? "";
      return (await candidates(ROOT, parts.filter((word) => word !== ""), current, async (completes) => [{ value: completes }])).map((candidate) => candidate.value);
    };
    expect(await offered("trace ")).toEqual(["calls", "wakes", "events", "errors", "subagent"]);
    expect(await offered("trace calls ")).toEqual(["calls"]);
    expect(await offered("trace calls --call-type ")).toEqual(["call-types"]);
    expect(await offered("trace calls 5 --diff --against ")).toEqual(["calls"]);
    expect(await offered("trace subagent ")).toEqual(["subagent-runs"]);
  });
});
