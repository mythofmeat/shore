import { describe, expect, test } from "bun:test";

import { isNanoGptProvider, placeNanogptBreakpoints } from "../src/llm/providers/nanogpt_config.ts";

interface Wire {
  role: string;
  content?: unknown;
  tool_calls?: unknown;
}

const FIVE_MINUTES = { type: "ephemeral" };
const AN_HOUR = { type: "ephemeral", ttl: "1h" };
const CALL = [{ id: "c1", type: "function", function: { name: "search", arguments: "{}" } }];

const text = (t: string) => ({ type: "text", text: t });
const marked = (t: string, cc: object = FIVE_MINUTES) => ({ type: "text", text: t, cache_control: cc });

function place(messages: Wire[], transientTail: number[] = [], ttl: "5m" | "1h" = "5m"): Wire[] {
  placeNanogptBreakpoints(messages, ttl, transientTail);
  return messages;
}

describe("where nano-gpt's cache breakpoints go", () => {
  test("the system prompt and the newest turn are marked, an hour ahead when asked", () => {
    expect(place([{ role: "system", content: "be kind" }, { role: "user", content: "hi" }], [], "1h")).toStrictEqual([
      { role: "system", content: [marked("be kind", AN_HOUR)] },
      { role: "user", content: [marked("hi", AN_HOUR)] },
    ]);
  });

  test("only the last of several system messages is marked, before any of its blocks about to be dropped, even with nothing after them", () => {
    expect(place([{ role: "system", content: "a" }, { role: "system", content: [text("b"), text("note")] }], [0, 1])).toStrictEqual([
      { role: "system", content: "a" },
      { role: "system", content: [marked("b"), text("note")] },
    ]);
  });

  test("a turn of bare tool calls passes its mark down to the turn before", () => {
    expect(place([{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }, { role: "assistant", content: null, tool_calls: CALL }])).toStrictEqual([
      { role: "user", content: [marked("q1")] },
      { role: "assistant", content: [marked("a1")] },
      { role: "assistant", content: null, tool_calls: CALL },
    ]);
  });

  test("a blank turn, in text or in blocks, passes its mark down to the turn before", () => {
    expect(place([{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }, { role: "tool", content: "   " }])).toStrictEqual([
      { role: "user", content: [marked("q1")] },
      { role: "assistant", content: [marked("a1")] },
      { role: "tool", content: "   " },
    ]);
    expect(place([{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }, { role: "user", content: [text(" "), text("")] }])).toStrictEqual([
      { role: "user", content: [marked("q1")] },
      { role: "assistant", content: [marked("a1")] },
      { role: "user", content: [text(" "), text("")] },
    ]);
  });

  test("a turn whose text is about to be dropped passes its mark down to the turn before", () => {
    expect(place([{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }, { role: "user", content: "for now" }], [0, 0, 1])).toStrictEqual([
      { role: "user", content: [marked("q1")] },
      { role: "assistant", content: [marked("a1")] },
      { role: "user", content: "for now" },
    ]);
  });

  test("within a turn the mark goes on the last block that is neither blank nor about to be dropped, whatever kind it is", () => {
    const picture = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
    expect(place([{ role: "user", content: [text("look"), picture, text("  "), text("for now")] }], [1])).toStrictEqual([
      { role: "user", content: [text("look"), { ...picture, cache_control: FIVE_MINUTES }, text("  "), text("for now")] },
    ]);
    expect(place([{ role: "user", content: [text("a"), text("b")] }])).toStrictEqual([{ role: "user", content: [text("a"), marked("b")] }]);
    expect(place([{ role: "user", content: [text("only")] }])).toStrictEqual([{ role: "user", content: [marked("only")] }]);
  });

  test("each turn's own count of blocks about to be dropped is the one used", () => {
    expect(place([{ role: "system", content: "s" }, { role: "user", content: "q1" }, { role: "assistant", content: [text("a"), text("for now")] }], [0, 0, 1])).toStrictEqual([
      { role: "system", content: [marked("s")] },
      { role: "user", content: [marked("q1")] },
      { role: "assistant", content: [marked("a"), text("for now")] },
    ]);
  });

  test("a turn already marked stops the walk down from a later one", () => {
    expect(place([
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: null, tool_calls: CALL },
      { role: "tool", content: "   " },
    ])).toStrictEqual([
      { role: "user", content: [marked("q1")] },
      { role: "assistant", content: "a1" },
      { role: "user", content: [marked("q2")] },
      { role: "assistant", content: null, tool_calls: CALL },
      { role: "tool", content: "   " },
    ]);
  });
});

test("nano-gpt is known by its provider key", () => {
  expect([isNanoGptProvider("nanogpt"), isNanoGptProvider("openai")]).toEqual([true, false]);
});
