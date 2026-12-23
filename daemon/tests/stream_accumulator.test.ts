import { describe, expect, test } from "bun:test";

import type { ContentBlock } from "../src/engine/types.ts";
import type { ServerMessage } from "../src/protocol/server.ts";
import { consumeStream, emitStreamEnd, type RegenStart, type StreamResult, type WrittenCall } from "../src/llm/stream.ts";
import type { StreamEvent, Usage } from "../src/llm/types.ts";

async function* events(list: readonly StreamEvent[]): AsyncIterable<StreamEvent> {
  for (const event of list) yield event;
}

async function consume(list: readonly StreamEvent[], regen: RegenStart = false) {
  const frames: ServerMessage[] = [];
  const outcome = await consumeStream(events(list), { regen, sink: (frame) => frames.push(frame), rid: "r1" });
  return { frames, outcome };
}

const usage: Usage = { input_tokens: 10, output_tokens: 5, cache_read_tokens: 2, cache_creation_tokens: 1 };
const context: Usage = { input_tokens: 30, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
const timing = { total_ms: 40, time_to_first_token_ms: 7 };
const done = (extra: Partial<Extract<StreamEvent, { type: "done" }>> = {}): StreamEvent => ({ type: "done", content: "the reply", finish_reason: "end_turn", usage, timing, ...extra });

test("a stream's text, thinking and tool calls come back in the order they arrived, each with what it carried", async () => {
  const { frames, outcome } = await consume([
    { type: "start", model: "claude-sonnet-5-5" },
    { type: "text", text: "Hel" },
    { type: "text", text: "lo" },
    { type: "ping" },
    { type: "thinking", text: "hmm" },
    { type: "thinking_signature", signature: "sig" },
    { type: "text", text: "after" },
    { type: "redacted_thinking", data: "hidden" },
    { type: "reasoning_details", details: [{ step: 1 }] },
    { type: "tool_use", id: "t1", name: "read", input: {}, input_error: "Unexpected end of input", input_length: 7, thought_signature: "ts" },
    { type: "call_complete", usage, timing, finish_reason: "tool_use", continuation: true },
    { type: "tool_use", id: "t2", name: "bash", input: { command: "ls" } },
    { type: "reasoning_content", reasoning: "worked it out" },
    done({ context_usage: context }),
  ]);
  expect(outcome).toEqual({
    ok: {
      content: "the reply",
      model: "claude-sonnet-5-5",
      finish_reason: "end_turn",
      usage,
      context_usage: context,
      timing,
      tool_uses: [
        { id: "t1", name: "read", input: {}, input_error: "Unexpected end of input", input_length: 7 },
        { id: "t2", name: "bash", input: { command: "ls" } },
      ],
      content_blocks: [
        { type: "text", text: "Hello" },
        { type: "thinking", thinking: "hmm", signature: "sig" },
        { type: "text", text: "after" },
        { type: "redacted_thinking", data: "hidden" },
        { type: "thinking", thinking: "", reasoning_details: [{ step: 1 }] },
        { type: "tool_use", id: "t1", name: "read", input: {}, input_error: "Unexpected end of input", input_length: 7, thought_signature: "ts" },
        { type: "tool_use", id: "t2", name: "bash", input: { command: "ls" } },
        { type: "thinking", thinking: "", reasoning_content: "worked it out" },
      ],
    },
  });
  expect(frames).toEqual([
    { type: "stream_start", rid: "r1", regen: false },
    { type: "stream_chunk", rid: "r1", text: "Hel", content_type: "text" },
    { type: "stream_chunk", rid: "r1", text: "lo", content_type: "text" },
    { type: "stream_chunk", rid: "r1", text: "hmm", content_type: "thinking" },
    { type: "stream_chunk", rid: "r1", text: "after", content_type: "text" },
  ]);
});

test("thinking ends where text, a hidden thought or a tool call begins, and text ends where a tool call begins, each carrying only what it has", async () => {
  const { outcome } = await consume([
    { type: "thinking", text: "first" },
    { type: "text", text: "said" },
    { type: "thinking", text: "second" },
    { type: "redacted_thinking", data: "hidden" },
    { type: "text", text: "then" },
    { type: "tool_use", id: "t1", name: "read", input: {} },
    { type: "thinking", text: "third" },
    { type: "tool_use", id: "t2", name: "read", input: {} },
    done(),
  ]);
  expect("ok" in outcome ? outcome.ok.content_blocks : []).toStrictEqual([
    { type: "thinking", thinking: "first" },
    { type: "text", text: "said" },
    { type: "thinking", thinking: "second" },
    { type: "redacted_thinking", data: "hidden" },
    { type: "text", text: "then" },
    { type: "tool_use", id: "t1", name: "read", input: {} },
    { type: "thinking", thinking: "third" },
    { type: "tool_use", id: "t2", name: "read", input: {} },
  ]);
});

test("text still gathering when the stream ends is kept as the reply's last block", async () => {
  const { outcome } = await consume([{ type: "start", model: "m" }, { type: "thinking", text: "hm" }, { type: "text", text: "the end" }, done()]);
  expect("ok" in outcome ? outcome.ok.content_blocks : []).toStrictEqual([{ type: "thinking", thinking: "hm" }, { type: "text", text: "the end" }]);
});

test("a stream with no start has no model, and the blocks a provider sends with its end take the place of what was gathered", async () => {
  const blocks = [{ type: "text" as const, text: "from the provider" }];
  const { outcome } = await consume([{ type: "text", text: "gathered" }, done({ content_blocks: blocks })]);
  expect(outcome).toEqual({ ok: { content: "the reply", model: "", finish_reason: "end_turn", usage, timing, tool_uses: [], content_blocks: blocks } });
});

test("a regenerated reply's start says so, and names what it replaces when there is anything", async () => {
  expect((await consume([{ type: "start", model: "m" }, done()], { replaces: ["a1", "a2"] })).frames[0]).toEqual({ type: "stream_start", rid: "r1", regen: true, replaces: ["a1", "a2"] });
  expect((await consume([{ type: "start", model: "m" }, done()], { replaces: [] })).frames[0]).toEqual({ type: "stream_start", rid: "r1", regen: true });
});

test("a provider's warning is passed on as it comes", async () => {
  expect((await consume([{ type: "provider_warning", message: "slow down" }, done()])).frames).toEqual([{ type: "provider_warning", rid: "r1", message: "slow down" }]);
});

test("an error ends the stream, as a stop when it was aborted and otherwise with what it knows", async () => {
  const cause = new Error("socket closed");
  expect((await consume([{ type: "error", message: "stopped", usage, timing, aborted: true }])).outcome).toEqual({ err: { kind: "aborted", message: "stopped" } });
  expect((await consume([{ type: "error", message: "overloaded", usage, timing, cause, retry_after_ms: 2000, timeout: true }])).outcome)
    .toEqual({ err: { kind: "stream_errored", cause, message: "overloaded", usage, timing, retry_after_ms: 2000, timeout: true } });
  expect((await consume([{ type: "error", message: "broke", usage, timing, timeout: false }])).outcome)
    .toEqual({ err: { kind: "stream_errored", message: "broke", usage, timing } });
});

test("a stream that ends without saying so is incomplete", async () => {
  expect((await consume([{ type: "text", text: "and then" }])).outcome).toEqual({ err: { kind: "incomplete_stream" } });
});

test("what a stream had gathered when it failed, broke off or threw is handed over, and nothing is once it finished", async () => {
  const handed = async (source: AsyncIterable<StreamEvent>): Promise<ContentBlock[][]> => {
    const cut: ContentBlock[][] = [];
    await consumeStream(source, { regen: false, sink: () => {}, cutShort: (blocks) => cut.push(blocks) }).catch(() => undefined);
    return cut;
  };
  expect(await handed(events([
    { type: "start", model: "m" },
    { type: "thinking", text: "hm" },
    { type: "text", text: "Hal" },
    { type: "text", text: "f" },
    { type: "error", message: "gone", usage, timing },
  ]))).toEqual([[{ type: "thinking", thinking: "hm" }, { type: "text", text: "Half" }]]);
  expect(await handed(events([{ type: "start", model: "m" }, { type: "thinking", text: "still" }]))).toEqual([[{ type: "thinking", thinking: "still" }]]);
  expect(await handed((async function* () {
    yield { type: "text", text: "then" } satisfies StreamEvent;
    throw new Error("the socket closed");
  })())).toEqual([[{ type: "text", text: "then" }]]);
  expect(await handed(events([{ type: "text", text: "all" }, done()]))).toEqual([]);
});

describe("the end of a reply on the wire", () => {
  const result = (content_blocks: ContentBlock[]): StreamResult => ({ content: "said", model: "m", finish_reason: "end_turn", usage, timing, tool_uses: [], content_blocks });
  const ended = (reply: StreamResult, options: Parameters<typeof emitStreamEnd>[2]): ServerMessage[] => {
    const frames: ServerMessage[] = [];
    emitStreamEnd((frame) => frames.push(frame), reply, options);
    return frames;
  };

  test("carries the reply's tokens, times and model, with the revision, request and message only when it has them", () => {
    const frame = {
      type: "stream_end" as const,
      content: "said",
      terminal_content_blocks: [],
      metadata: { tokens: { input: 10, output: 5, cache_read: 2, cache_write: 1 }, timing: { total_ms: 40, ttft_ms: 7 }, model: "m" },
      finish_reason: "end_turn",
    };
    expect(ended(result([]), { isFinal: true, rid: "r1", msgId: "m1", revision: 4 })).toStrictEqual([{ ...frame, rid: "r1", msg_id: "m1", is_final: true, revision: 4 }]);
    expect(ended(result([]), { isFinal: false })).toStrictEqual([{ ...frame, rid: null, msg_id: null, is_final: false }]);
  });

  test("sends every kind of block as the wire knows it, leaving out what only the daemon keeps", () => {
    const picture = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: "AAAA" } };
    const [frame] = ended(result([
      { type: "text", text: "said" },
      { type: "thinking", thinking: "signed", signature: "sig", reasoning_content: "kept here" },
      { type: "thinking", thinking: "plain" },
      { type: "tool_use", id: "t1", name: "read", input: { path: "a" }, thought_signature: "ts", input_error: "bad", input_length: 3 },
      { type: "tool_use", id: "t2", name: "bash", input: {} },
      { type: "redacted_thinking", data: "hidden" },
      { type: "tool_result", tool_use_id: "t1", content: "contents" },
      { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "failed" }, picture, { type: "media", source: { type: "base64", media_type: "audio/wav", data: "UklG" } }], is_error: true },
      picture,
    ]), { isFinal: true });
    expect(frame?.type === "stream_end" ? frame.terminal_content_blocks : undefined).toStrictEqual([
      { type: "text", text: "said" },
      { type: "thinking", thinking: "signed", signature: "sig" },
      { type: "thinking", thinking: "plain" },
      { type: "tool_use", id: "t1", name: "read", input: { path: "a" }, thought_signature: "ts" },
      { type: "tool_use", id: "t2", name: "bash", input: {} },
      { type: "redacted_thinking", data: "hidden" },
      { type: "tool_result", tool_use_id: "t1", content: "contents", is_error: false },
      { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "failed" }, picture], is_error: true },
      picture,
    ]);
  });
});

test("a signature ends its thinking, so thinking blocks in a row stay apart, and one with no text keeps its place after the text before it", async () => {
  const { outcome } = await consume([
    { type: "thinking", text: "ponder" },
    { type: "thinking_signature", signature: "sig-1" },
    { type: "thinking", text: "The bed is dry." },
    { type: "thinking_signature", signature: "sig-2" },
    { type: "text", text: "Looking." },
    { type: "thinking_signature", signature: "sig-3" },
    { type: "text", text: "Done." },
    done(),
  ]);
  expect(outcome).toMatchObject({
    ok: {
      content_blocks: [
        { type: "thinking", thinking: "ponder", signature: "sig-1" },
        { type: "thinking", thinking: "The bed is dry.", signature: "sig-2" },
        { type: "text", text: "Looking." },
        { type: "thinking", thinking: "", signature: "sig-3" },
        { type: "text", text: "Done." },
      ],
    },
  });
});

describe("tool calls as they are written", () => {
  const input = (id: string, text: string, name = "bash"): StreamEvent => ({ type: "tool_input", id, name, text });
  const use = (id: string, value: unknown, extra: Partial<Extract<StreamEvent, { type: "tool_use" }>> = {}): StreamEvent => ({ type: "tool_use", id, name: "bash", input: value, ...extra });
  const handed = async (list: readonly StreamEvent[]): Promise<WrittenCall[]> => {
    let written: WrittenCall[] = [];
    await consumeStream(events(list), { regen: false, sink: () => {}, cutShort: (_blocks, calls) => { written = calls; } });
    return written;
  };
  const cutIn = (outcome: Awaited<ReturnType<typeof consume>>["outcome"]) => "ok" in outcome ? [outcome.ok.cut_off, outcome.ok.content_blocks] : undefined;

  test("go to the client piece by piece, under the call they belong to", async () => {
    const { frames } = await consume([input("t1", ""), input("t1", '{"command":'), input("t2", "{", "read")]);
    expect(frames).toEqual([
      { type: "tool_input", rid: "r1", tool_id: "t1", tool_name: "bash", text: "" },
      { type: "tool_input", rid: "r1", tool_id: "t1", tool_name: "bash", text: '{"command":' },
      { type: "tool_input", rid: "r1", tool_id: "t2", tool_name: "read", text: "{" },
    ]);
    const quiet: ServerMessage[] = [];
    await consumeStream(events([input("t1", "")]), { regen: false, sink: (frame) => quiet.push(frame) });
    expect(quiet).toMatchObject([{ type: "tool_input", rid: null }]);
  });

  test("written since the last words or thought are handed over when the stream is cut, finished or not", async () => {
    expect(await handed([input("t1", "{}"), use("t1", {}), input("t2", '{"a'), input("t2", '":1')])).toEqual([{ id: "t1", name: "bash", text: "{}" }, { id: "t2", name: "bash", text: '{"a":1' }]);
    expect(await handed([input("t1", "{}"), { type: "text", text: "Next." }, input("t2", "{")])).toEqual([{ id: "t2", name: "bash", text: "{" }]);
    expect(await handed([input("t1", "{}"), { type: "thinking", text: "Hm." }])).toEqual([]);
  });

  test("a reply that ends partway through one says what it had written, and keeps no such call among its blocks", async () => {
    const broken = use("t2", {}, { input_error: "Unterminated string", input_length: 14 });
    const { outcome } = await consume([{ type: "text", text: "Now." }, input("t1", '{"command":"ls"}'), use("t1", { command: "ls" }), input("t2", '{"command":"ec'), broken, done({ finish_reason: "refusal" })]);
    expect(cutIn(outcome)).toEqual([[{ name: "bash", input: { command: "ec" } }], [{ type: "text", text: "Now." }, { type: "tool_use", id: "t1", name: "bash", input: { command: "ls" } }]]);
    const sent = done({ finish_reason: "refusal", content_blocks: [{ type: "text", text: "Now." }, { type: "tool_use", id: "t3", name: "bash", input: {} }, { type: "tool_use", id: "t4", name: "bash", input: {} }] });
    expect(cutIn((await consume([input("t3", ""), sent])).outcome)).toEqual([[{ name: "bash", input: {} }], [{ type: "text", text: "Now." }, { type: "tool_use", id: "t4", name: "bash", input: {} }]]);
  });

  test("a reply that ends to have its calls run was not cut off, however a call was written", async () => {
    const broken = use("t1", {}, { input_error: "bad", input_length: 1 });
    const { outcome } = await consume([input("t1", "{"), broken, done({ finish_reason: "tool_use" })]);
    expect("ok" in outcome && outcome.ok).not.toHaveProperty("cut_off");
    expect(cutIn(outcome)?.[1]).toHaveLength(1);
  });
});
