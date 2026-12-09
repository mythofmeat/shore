import { describe, expect, test } from "bun:test";

import type { TranscriptRecord } from "../src/call_store.ts";
import type { GenerateResponse } from "../src/llm/types.ts";
import { buildEntry, recordTranscript } from "../src/transcript_capture.ts";

const TIMING = { total_ms: 5, time_to_first_token_ms: 1 };
const USAGE = { input_tokens: 10, output_tokens: 3, cache_read_tokens: 4, cache_creation_tokens: 2 };

function response(over: Partial<GenerateResponse> = {}): GenerateResponse {
  return { content: "", content_blocks: [], finish_reason: "end_turn", usage: USAGE, timing: TIMING, model: "claude-test", ...over };
}

describe("a transcript entry", () => {
  test("keeps the reasoning that says something, marks redacted reasoning, and joins the text blocks that aren't empty", () => {
    const entry = buildEntry({
      content_blocks: [
        { type: "thinking", thinking: "plan the reply" },
        { type: "thinking", thinking: " \n " },
        { type: "redacted_thinking", data: "opaque" },
        { type: "text", text: "" },
        { type: "text", text: "Hello" },
        { type: "tool_use", id: "t1", name: "read", input: { path: "a" } },
        { type: "text", text: "" },
        { type: "text", text: "World" },
      ],
    }, [{ name: "read", input: { path: "a" }, output: "contents", isError: false }]);
    expect(entry).toStrictEqual({
      reasoning: ["plan the reply", "[redacted thinking]"],
      text: "Hello\nWorld",
      tool_calls: [{ name: "read", input: { path: "a" }, output: "contents", is_error: false }],
    });
  });

  test("with nothing said is empty", () => {
    expect(buildEntry({ content_blocks: [{ type: "tool_use", id: "t1", name: "read", input: {} }] }, [])).toStrictEqual({ reasoning: [], text: "", tool_calls: [] });
  });
});

describe("recording a transcript entry", () => {
  const recorded = (over: Partial<GenerateResponse>, provider?: string): TranscriptRecord[] => {
    const records: TranscriptRecord[] = [];
    recordTranscript({ recordTranscript: (record) => records.push(record) }, {
      source: "autonomy",
      character: "ada",
      callType: "wake",
      thread: "ring",
      turn: "wake 2026-05-06T07:00:00.000Z",
      iteration: 2,
      provider,
      response: response(over),
      tools: [],
      now: () => new Date("2026-05-06T07:08:09Z"),
    });
    return records;
  };

  test("stores who made the call, the model, the usage and the entry", () => {
    expect(recorded({ content_blocks: [{ type: "text", text: "hi" }] }, "work")).toStrictEqual([{
      ts: new Date("2026-05-06T07:08:09Z"),
      source: "autonomy",
      character: "ada",
      call_type: "wake",
      thread: "ring",
      turn: "wake 2026-05-06T07:00:00.000Z",
      iteration: 2,
      model: "claude-test",
      provider: "work",
      finish_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 3, cache_read_tokens: 4, cache_write_tokens: 2 },
      entry_json: JSON.stringify({ reasoning: [], text: "hi", tool_calls: [] }),
    }]);
  });

  test("a response with no model name and no provider stores neither", () => {
    expect(recorded({ model: "" }).map((record) => [record.model, record.provider])).toEqual([[null, null]]);
  });
});
