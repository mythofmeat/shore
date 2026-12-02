import { expect, test } from "bun:test";

import { decodeBody } from "../src/commands/decode_body.ts";

type Frame = Record<string, unknown>;

function anthropicStream(...frames: Frame[]): string {
  return frames.map((frame) => `event: ${String(frame["type"])}\ndata: ${JSON.stringify(frame)}\n\n`).join("");
}

function sse(...frames: unknown[]): string {
  return `${frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")}data: [DONE]\n\n`;
}

function jsonLines(...events: unknown[]): string {
  return events.map((event) => JSON.stringify(event)).join("\n");
}

const usage = { input_tokens: 9, output_tokens: 4, cache_read_tokens: 0, cache_creation_tokens: 0 };
const timing = { total_ms: 120, time_to_first_token_ms: 30 };

test("a body that is one JSON document comes back parsed, and a missing body stays missing", () => {
  expect(decodeBody('{"model":"claude-opus-4-6","messages":[]}')).toEqual({ model: "claude-opus-4-6", messages: [] });
  expect(decodeBody("null")).toBeNull();
  expect(decodeBody(null)).toBeNull();
});

test("a body that is neither JSON nor a stream comes back as the text it was", () => {
  expect(decodeBody("<html>502 Bad Gateway</html>")).toBe("<html>502 Bad Gateway</html>");
  expect(decodeBody("")).toBe("");
  expect(decodeBody("\n\n")).toBe("\n\n");
});

test("an Anthropic message stream is shown as the reply it built", () => {
  const body = anthropicStream(
    { type: "message_start", message: { id: "msg_1", model: "claude-opus-4-6", usage: { input_tokens: 12, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Check the file" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "." } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "ping" },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Reading" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: " it" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "!" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "read", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":' } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"a.txt"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } },
    { type: "message_stop" },
  );

  expect(decodeBody(body)).toEqual({
    stream: "sse",
    model: "claude-opus-4-6",
    content: "Reading it!",
    thinking: "Check the file.",
    tool_calls: [{ id: "toolu_1", name: "read", arguments: { path: "a.txt" } }],
    finish_reason: "tool_use",
    usage: { input_tokens: 12, output_tokens: 40 },
    chunk_count: 18,
  });
});

test("an Anthropic stream with no thinking or tools leaves those out", () => {
  const body = anthropicStream(
    { type: "message_start", message: { model: "claude-haiku-4-5" } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
  );

  expect(decodeBody(body)).toStrictEqual({ stream: "sse", model: "claude-haiku-4-5", content: "Hi", finish_reason: "end_turn", chunk_count: 5 });
});

test("an Anthropic tool call's arguments are parsed when complete, empty when none came, and kept as text when cut short", () => {
  const body = anthropicStream(
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_a", name: "now" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_b", name: "wait" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "5" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_c", name: "write" } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{" } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 3, content_block: { type: "tool_use" } },
    { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"path":"b"' } },
    { type: "content_block_stop", index: 3 },
  );

  expect(decodeBody(body)).toEqual({
    stream: "sse",
    content: "",
    tool_calls: [
      { id: "toolu_a", name: "now", arguments: {} },
      { id: "toolu_b", name: "wait", arguments: 5 },
      { id: "toolu_c", name: "write", arguments: null, arguments_unparsed: "{" },
      { id: "", name: "", arguments: null, arguments_unparsed: '{"path":"b"' },
    ],
    chunk_count: 11,
  });
});

test("Anthropic deltas and stops for blocks the capture never saw start are passed over", () => {
  const body = anthropicStream(
    { type: "content_block_delta", index: 4, delta: { type: "input_json_delta", partial_json: '{"a":1}' } },
    { type: "content_block_stop", index: 4 },
    { type: "content_block_delta", index: 5, delta: { type: "text_delta", text: "tail" } },
  );

  expect(decodeBody(body)).toEqual({ stream: "sse", content: "tail", chunk_count: 3 });
});

test("Anthropic frames that lack their payload are passed over", () => {
  const body = anthropicStream(
    { type: "message_start", message: null },
    { type: "content_block_start", index: 0, content_block: null },
    { type: "content_block_delta", index: 0, delta: null },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: null, usage: null },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } },
  );

  expect(decodeBody(body)).toStrictEqual({ stream: "sse", content: "", finish_reason: "max_tokens", chunk_count: 6 });
});

test("an Anthropic stream that failed part way shows the error it ended with", () => {
  const overloaded = { type: "overloaded_error", message: "Overloaded" };
  const body = anthropicStream(
    { type: "message_start", message: { model: "claude-opus-4-6", usage: { input_tokens: 3 } } },
    { type: "error", error: overloaded },
  );

  expect(decodeBody(body)).toEqual({ stream: "sse", model: "claude-opus-4-6", content: "", usage: { input_tokens: 3 }, error: overloaded, chunk_count: 2 });
  expect(decodeBody(anthropicStream({ type: "message_delta", delta: {} }, { type: "error" }))).toEqual({ stream: "sse", content: "", error: { type: "error" }, chunk_count: 2 });
});

test("a capture holding any one kind of Anthropic frame is still read as an Anthropic stream", () => {
  expect(decodeBody(anthropicStream({ type: "message_start", message: { model: "claude-opus-4-6", usage: {} } }))).toEqual({ stream: "sse", model: "claude-opus-4-6", content: "", usage: {}, chunk_count: 1 });
  expect(decodeBody(anthropicStream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_1", name: "now" } }, { type: "content_block_stop", index: 0 }))).toEqual({ stream: "sse", content: "", tool_calls: [{ id: "toolu_1", name: "now", arguments: {} }], chunk_count: 2 });
  expect(decodeBody(anthropicStream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "end" } }))).toEqual({ stream: "sse", content: "end", chunk_count: 1 });
  expect(decodeBody(anthropicStream({ type: "message_delta", delta: { stop_reason: "end_turn" } }))).toEqual({ stream: "sse", content: "", finish_reason: "end_turn", chunk_count: 1 });
});

test("a chat completions stream is shown as the reply it built", () => {
  const body = sse(
    { id: "c1", model: "gpt-5", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }], usage: null },
    { id: "c1", model: "gpt-5", choices: [{ index: 0, delta: { reasoning_content: "Plan" } }] },
    { id: "c1", model: "", choices: [{ index: 0, delta: { reasoning: " it" } }] },
    { id: "c1", choices: [{ index: 0, delta: { content: "Sure" } }] },
    { id: "c1", choices: [{ index: 0, delta: { content: "." } }] },
    { id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: "" } }] } }] },
    { id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path"' } }] } }] },
    { id: "c1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':"a"}' } }] } }] },
    { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "" }], error: null },
    { id: "c1", choices: [], usage: { prompt_tokens: 20, completion_tokens: 7 } },
  );

  expect(decodeBody(body)).toEqual({
    stream: "sse",
    model: "gpt-5",
    content: "Sure.",
    thinking: "Plan it",
    tool_calls: [{ id: "call_1", name: "read", arguments: { path: "a" } }],
    finish_reason: "tool_calls",
    usage: { prompt_tokens: 20, completion_tokens: 7 },
    chunk_count: 11,
  });
});

test("a chat completions stream with only text leaves thinking, tools, usage and errors out", () => {
  const body = sse({ model: "m", choices: [{ delta: { content: "Hi" } }] }, { choices: [{ delta: {}, finish_reason: "stop" }], usage: null, error: null });

  expect(decodeBody(body)).toStrictEqual({ stream: "sse", model: "m", content: "Hi", finish_reason: "stop", chunk_count: 2 });
});

test("parallel chat completions tool calls are put in index order with their arguments joined", () => {
  const body = sse(
    { choices: [{ delta: { tool_calls: [{ index: 2, id: "call_c", function: { name: "third", arguments: "{}" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "first", arguments: '{"n":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, function: { name: "second" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "", function: { arguments: "1}" } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: "{" } }, null] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 3, id: "call_d" }] } }] },
  );

  expect(decodeBody(body)).toEqual({
    stream: "sse",
    content: "",
    tool_calls: [
      { id: "call_a", name: "first", arguments: { n: 1 } },
      { id: "tc_1", name: "second", arguments: null, arguments_unparsed: "{" },
      { id: "call_c", name: "third", arguments: {} },
      { id: "call_d", name: "", arguments: {} },
    ],
    chunk_count: 6,
  });
});

test("chat completions tool calls without an index are placed by their position in the delta", () => {
  const body = sse({ choices: [{ delta: { tool_calls: [{ function: { name: "a", arguments: "{}" } }, { id: "call_b", function: { name: "b", arguments: "{}" } }] } }] });

  expect(decodeBody(body)).toEqual({
    stream: "sse",
    content: "",
    tool_calls: [{ id: "tc_0", name: "a", arguments: {} }, { id: "call_b", name: "b", arguments: {} }],
    chunk_count: 1,
  });
});

test("chat completions frames without choices, odd choices and whole messages are all read", () => {
  const rateLimited = { message: "rate limited", code: 429 };
  const body = sse(
    { model: "gpt-5", usage: { prompt_tokens: 1 } },
    { choices: [null, { finish_reason: "length" }] },
    { choices: [{ message: { content: "Whole" } }] },
    { choices: [{ delta: { content: "!", tool_calls: "none" } }], usage: null },
    { error: rateLimited },
  );

  expect(decodeBody(body)).toEqual({ stream: "sse", model: "gpt-5", content: "Whole!", finish_reason: "length", usage: { prompt_tokens: 1 }, error: rateLimited, chunk_count: 5 });
});

test("a stream's keep-alives, end marker, frames without a space and frames that aren't objects are passed over", () => {
  const body = 'data:{"model":"m","choices":[{"delta":{"content":"a"}}]}\r\n\r\n: keep-alive\n\ndata:\n\ndata: 5\n\ndata: "text"\n\ndata: [1]\n\ndata: null\n\ndata: [DONE]\r\n';

  expect(decodeBody(body)).toEqual({ stream: "sse", model: "m", content: "a", chunk_count: 1 });
});

test("a stream with a frame that isn't JSON, or with no frames at all, is shown as captured", () => {
  const broken = 'data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: {"choices":\n\n';
  expect(decodeBody(broken)).toBe(broken);
  const onlyDone = "event: done\ndata: [DONE]\n\n";
  expect(decodeBody(onlyDone)).toBe(onlyDone);
  const onlyEvents = "event: ping\n\nevent: ping\n";
  expect(decodeBody(onlyEvents)).toBe(onlyEvents);
});

test("a captured stream of events is shown as the reply it built", () => {
  const body = jsonLines(
    { type: "start", model: "claude-opus-4-6" },
    { type: "thinking", text: "Look" },
    { type: "thinking_signature", signature: "sig" },
    { type: "reasoning_content", reasoning: " first" },
    { type: "text", text: "Here" },
    { type: "ping" },
    { type: "tool_use", id: "toolu_1", name: "read", input: { path: "a" } },
    { type: "provider_event", provider: "anthropic", event: { kind: "retry" } },
    { type: "call_complete", usage: { ...usage, output_tokens: 1 }, timing: { total_ms: 1, time_to_first_token_ms: 1 }, finish_reason: "tool_use", continuation: true },
    { type: "text", text: " it is" },
    { type: "done", content: "Here it is", finish_reason: "end_turn", usage, timing },
  );

  expect(decodeBody(body)).toEqual({
    stream: "events",
    model: "claude-opus-4-6",
    content: "Here it is",
    thinking: "Look first",
    tool_calls: [{ id: "toolu_1", name: "read", arguments: { path: "a" } }],
    finish_reason: "end_turn",
    usage,
    timing,
    provider_events: [{ type: "provider_event", provider: "anthropic", event: { kind: "retry" } }],
    chunk_count: 11,
  });
});

test("a captured stream that only finished shows what the finish reported and leaves the rest out", () => {
  const body = jsonLines({ type: "start", model: "" }, { type: "done", content: "All at once", finish_reason: "stop", usage, timing });

  expect(decodeBody(body)).toStrictEqual({ stream: "events", content: "All at once", finish_reason: "stop", usage, timing, chunk_count: 2 });
});

test("a captured stream that stopped after a completed round shows that round's finish, usage and timing", () => {
  const body = jsonLines({ type: "text", text: "Checking" }, { type: "call_complete", usage, timing, finish_reason: "tool_use", continuation: true });

  expect(decodeBody(body)).toEqual({ stream: "events", content: "Checking", finish_reason: "tool_use", usage, timing, chunk_count: 2 });
});

test("a captured stream keeps its streamed text over the finish's copy, however short", () => {
  const body = jsonLines({ type: "text", text: "A" }, { type: "done", content: "Different", finish_reason: "stop", usage, timing });

  expect(decodeBody(body)).toEqual({ stream: "events", content: "A", finish_reason: "stop", usage, timing, chunk_count: 2 });
});

test("a captured stream that ended in an error shows the error with the usage and timing it reported", () => {
  const body = jsonLines(
    { type: "text", text: "Par" },
    { type: "call_complete", usage: { ...usage, output_tokens: 1 }, timing: { total_ms: 5, time_to_first_token_ms: 2 }, finish_reason: "tool_use", continuation: true },
    { type: "error", message: "overloaded", usage, timing },
  );

  expect(decodeBody(body)).toEqual({ stream: "events", content: "Par", finish_reason: "tool_use", usage, timing, error: "overloaded", chunk_count: 3 });
  expect(decodeBody(jsonLines({ type: "error" }, { type: "ping" }))).toEqual({ stream: "events", content: "", error: { type: "error" }, chunk_count: 2 });
});

test("captured tool calls keep their id and name as text and say when their input could not be read", () => {
  const body = jsonLines(
    { type: "tool_use", id: 7, name: true, input_error: "Unexpected end of JSON input" },
    { type: "tool_use", name: "now", input: {}, input_error: "" },
    { type: "tool_use", id: { nested: 1 }, name: null, input: [1] },
  );

  expect(decodeBody(body)).toEqual({
    stream: "events",
    content: "",
    tool_calls: [
      { id: "7", name: "true", arguments: null, arguments_unparsed: "Unexpected end of JSON input" },
      { id: "", name: "now", arguments: {} },
      { id: "", name: "", arguments: [1] },
    ],
    chunk_count: 3,
  });
});

test("each kind of captured event is read only for its own fields", () => {
  const body = jsonLines(
    { type: "start", model: "m", text: "stray" },
    { type: "thinking", text: "Hm", reasoning: "stray" },
    { type: "tool_use", id: "t", name: "n", input: {}, content: "stray", finish_reason: "stray", usage: { stray: 1 }, timing: { stray: 1 } },
  );

  expect(decodeBody(body)).toStrictEqual({ stream: "events", model: "m", content: "", thinking: "Hm", tool_calls: [{ id: "t", name: "n", arguments: {} }], chunk_count: 3 });
});

test("captured events of kinds the decoder doesn't know are listed apart", () => {
  const warning = { type: "provider_warning", message: "deprecated model" };
  const untyped = { note: "no type" };
  const body = jsonLines({ type: "text", text: "ok" }, warning, untyped, { type: "redacted_thinking", data: "x" }, { type: "reasoning_details", details: [] });

  expect(decodeBody(body)).toEqual({ stream: "events", content: "ok", unrecognized_events: [warning, untyped], chunk_count: 5 });
});

test("JSON lines that aren't captured events are listed as they are", () => {
  expect(decodeBody('{"a":1}\n\n{"b":2}\n')).toEqual({ stream: "events", events: [{ a: 1 }, { b: 2 }], chunk_count: 2 });
  expect(decodeBody('{"type":"text","text":"x"}\n5\n[1]\n"s"')).toEqual({ stream: "events", events: [{ type: "text", text: "x" }, 5, [1], "s"], chunk_count: 4 });
  expect(decodeBody("null\nnull")).toEqual({ stream: "events", events: [null, null], chunk_count: 2 });
});

test("JSON lines with one line that isn't JSON are shown as captured", () => {
  const cut = '{"type":"text","text":"a"}\n{"type":"text","te';
  expect(decodeBody(cut)).toBe(cut);
});
