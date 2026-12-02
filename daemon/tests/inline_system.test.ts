import { describe, expect, test } from "bun:test";

import { foldInlineSystemMessages, foldInlineSystemMessagesWithTail } from "../src/llm/inline_system.ts";
import type { WireMessage } from "../src/llm/types.ts";

const say = (role: WireMessage["role"], text: string, transient_tail?: number): WireMessage => ({
  role,
  content: [{ type: "text", text }],
  ...(transient_tail === undefined ? {} : { transient_tail }),
});

describe("folding system messages into the conversation", () => {
  test("turns with no system message pass through as they are, each with its transient tail or none", () => {
    const turns = [say("user", "hi"), say("assistant", "hello", 1)];
    const folded = foldInlineSystemMessagesWithTail(turns);
    expect(folded.transientTail).toEqual([0, 1]);
    expect(folded.turns).toHaveLength(2);
    expect(folded.turns.every((turn, i) => turn === turns[i])).toBe(true);
  });

  test("system messages after a user turn join it as text, each adding one to its transient tail", () => {
    const user = say("user", "hi", 2);
    const folded = foldInlineSystemMessagesWithTail([user, say("system", "it is noon"), say("system", "a file changed")]);
    expect(folded).toEqual({
      turns: [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "text", text: "it is noon" }, { type: "text", text: "a file changed" }], transient_tail: 2 }],
      transientTail: [4],
    });
    expect(user.content).toHaveLength(1);
  });

  test("a system message with nothing before it, or after an assistant turn, becomes a user turn of its own with only its text", () => {
    const note: WireMessage = { role: "system", content: [{ type: "text", text: "it is " }, { type: "tool_use", id: "t", name: "x", input: {} }, { type: "text", text: "noon" }] };
    const folded = foldInlineSystemMessagesWithTail([say("system", "be brief"), say("user", "hi"), say("assistant", "hello"), note]);
    expect(folded).toEqual({
      turns: [
        { role: "user", content: [{ type: "text", text: "be brief" }] },
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "assistant", content: [{ type: "text", text: "hello" }] },
        { role: "user", content: [{ type: "text", text: "it is noon" }] },
      ],
      transientTail: [1, 0, 0, 1],
    });
  });

  test("without the tails, only the folded turns come back", () => {
    expect(foldInlineSystemMessages([say("user", "hi"), say("system", "noon")])).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }, { type: "text", text: "noon" }] },
    ]);
  });
});
