import { expect, test } from "bun:test";

import { ADDED_MESSAGES_OPEN, agyPrompt, EARLIER_MESSAGES_CLOSE, EARLIER_MESSAGES_OPEN } from "../src/llm/providers/agy_prompt.ts";
import type { WireMessage } from "../src/llm/types.ts";

const PNG = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } } as const;
const JPEG = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } } as const;

test("a lone user message is sent as it is, text and pictures in order", () => {
  expect(agyPrompt([{ role: "user", content: [{ type: "text", text: "look at this" }, PNG, { type: "text", text: "and this" }, JPEG] }])).toEqual([
    { type: "text", text: "look at this" },
    { type: "image", mimeType: "image/png", data: "AAAA" },
    { type: "text", text: "and this" },
    { type: "image", mimeType: "image/jpeg", data: "BBBB" },
  ]);
  expect(agyPrompt([])).toEqual([]);
  expect(agyPrompt([{ role: "user", content: [{ type: "text", text: "" }] }])).toEqual([]);
});

test("earlier messages are written out before the newest user message, by role, with tool calls and results, pictures in place and thinking left out", () => {
  const messages: WireMessage[] = [
    { role: "system", content: [{ type: "text", text: "A new day began." }] },
    { role: "user", content: [{ type: "text", text: "what is in the folder?" }, PNG] },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "I should look.", signature: "sig" },
        { type: "redacted_thinking", data: "xx" },
        { type: "text", text: "Let me look." },
        { type: "tool_use", id: "t1", name: "bash", input: { command: "ls" } },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "a.txt\nb.txt" },
        { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "no such file" }, JPEG], is_error: true },
      ],
    },
    { role: "assistant", content: [{ type: "text", text: "Two files." }] },
    { role: "user", content: [{ type: "text", text: "thanks" }, { type: "text", text: "and now?" }] },
  ];
  expect(EARLIER_MESSAGES_OPEN).toBe("This conversation began before this session. Its messages so far, oldest first:\n\n");
  expect(EARLIER_MESSAGES_CLOSE).toBe("\nThe conversation goes on from here.\n\n");
  expect(agyPrompt(messages)).toEqual([
    {
      type: "text",
      text: `${EARLIER_MESSAGES_OPEN}<message from="system">\nA new day began.\n</message>\n<message from="user">\nwhat is in the folder?`,
    },
    { type: "image", mimeType: "image/png", data: "AAAA" },
    {
      type: "text",
      text: [
        "</message>",
        '<message from="assistant">',
        "Let me look.",
        '<tool_call name="bash">{"command":"ls"}</tool_call>',
        "</message>",
        '<message from="user">',
        "<tool_result>",
        "a.txt",
        "b.txt",
        "</tool_result>",
        "<tool_result failed>",
        "no such file",
      ].join("\n"),
    },
    { type: "image", mimeType: "image/jpeg", data: "BBBB" },
    {
      type: "text",
      text: `</tool_result>\n</message>\n<message from="assistant">\nTwo files.\n</message>\n${EARLIER_MESSAGES_CLOSE}thanks\nand now?`,
    },
  ]);
});

test("one earlier message is written out before the newest one", () => {
  expect(agyPrompt([
    { role: "assistant", content: [{ type: "text", text: "Good morning." }] },
    { role: "user", content: [{ type: "text", text: "morning" }] },
  ])).toEqual([{ type: "text", text: `${EARLIER_MESSAGES_OPEN}<message from="assistant">\nGood morning.\n</message>\n${EARLIER_MESSAGES_CLOSE}morning` }]);
});

test("when the newest message is not the user's, every message is written out and nothing follows", () => {
  expect(agyPrompt([
    { role: "user", content: [{ type: "text", text: "hello" }] },
    { role: "assistant", content: [{ type: "text", text: "hi" }] },
  ])).toEqual([{
    type: "text",
    text: `${EARLIER_MESSAGES_OPEN}<message from="user">\nhello\n</message>\n<message from="assistant">\nhi\n</message>\n\nThe conversation goes on from here.`,
  }]);
});

test("messages a session has not seen yet are written out as added since its last reply, not as a conversation from before it", () => {
  const messages: WireMessage[] = [
    { role: "system", content: [{ type: "text", text: "Ada is on holiday." }] },
    { role: "user", content: [{ type: "text", text: "where are you?" }] },
  ];
  expect(agyPrompt(messages, true)).toEqual([
    { type: "text", text: `${ADDED_MESSAGES_OPEN}<message from="system">\nAda is on holiday.\n</message>\n${EARLIER_MESSAGES_CLOSE}where are you?` },
  ]);
  expect(agyPrompt(messages, false)).toEqual(agyPrompt(messages));
  expect(agyPrompt(messages.slice(1), true)).toEqual([{ type: "text", text: "where are you?" }]);
  expect(ADDED_MESSAGES_OPEN).toBe("These messages were added to this conversation since your last reply, oldest first:\n\n");
});
