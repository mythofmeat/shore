import { describe, expect, test } from "bun:test";

import { sdkFromWire, streamErrorEvent } from "../src/llm/types.ts";

const USAGE = { input_tokens: 3, output_tokens: 2, cache_read_tokens: 1, cache_creation_tokens: 0 };

describe("an sdk named on the wire", () => {
  test("is read as itself, Moonshot's provider name stands for its sdk, and anything else is none", () => {
    expect(sdkFromWire("gemini")).toBe("gemini");
    expect(sdkFromWire("moonshotai")).toBe("moonshot");
    expect(sdkFromWire("moonshot")).toBe("moonshot");
    expect(sdkFromWire("bogus")).toBeUndefined();
  });
});

describe("a stream that fails", () => {
  test("reports the error's message, its usage, and its times from the start of the call", () => {
    const clock = () => 250;
    expect(streamErrorEvent(new Error("socket closed"), USAGE, 100, 130, clock)).toStrictEqual({
      type: "error",
      message: "socket closed",
      usage: USAGE,
      timing: { total_ms: 150, time_to_first_token_ms: 30 },
    });
  });

  test("before any token arrives waits nothing for the first one, and anything thrown that isn't an Error is told as text", () => {
    expect(streamErrorEvent("gave up", USAGE, 100, 0, () => 400)).toStrictEqual({
      type: "error",
      message: "gave up",
      usage: USAGE,
      timing: { total_ms: 300, time_to_first_token_ms: 0 },
    });
  });

  test("that a provider refused reads as what the provider said", () => {
    const refusal = Object.assign(new Error("Overloaded (path: /v1/messages, type: overloaded_error)"), { error: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } });
    expect(streamErrorEvent(refusal, USAGE, 0, 0, () => 10).message).toBe("Overloaded");
  });

  test("carries the wait the provider asked for", () => {
    const refusal = Object.assign(new Error("slow down"), { headers: { "retry-after": "2" } });
    expect(streamErrorEvent(refusal, USAGE, 0, 0, () => 10)).toMatchObject({ message: "slow down", retry_after_ms: 2000 });
  });
});
