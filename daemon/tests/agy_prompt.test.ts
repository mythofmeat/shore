import { expect, test } from "bun:test";

import { ADDED_MESSAGES_CLOSE, ADDED_MESSAGES_OPEN, agyOpening, agyPrompt, EARLIER_MESSAGES_CLOSE, EARLIER_MESSAGES_OPEN, EARLIER_PICTURES, GOES_ON, pictureMark } from "../src/llm/providers/agy_prompt.ts";
import type { AcpContent } from "../src/llm/acp/types.ts";
import type { WireMessage } from "../src/llm/types.ts";

const PNG = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } } as const;
const JPEG = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } } as const;

function user(text: string): WireMessage {
  return { role: "user", content: [{ type: "text", text }] };
}

function note(text: string): WireMessage {
  return { role: "system", content: [{ type: "text", text }] };
}

test("a lone user message is sent as it is, text and pictures in order, and a new session for it has nothing added to its system prompt", () => {
  const lone: WireMessage[] = [{ role: "user", content: [{ type: "text", text: "look at this" }, PNG, { type: "text", text: "and this" }, JPEG] }];
  const sent: AcpContent[] = [
    { type: "text", text: "look at this" },
    { type: "image", mimeType: "image/png", data: "AAAA" },
    { type: "text", text: "and this" },
    { type: "image", mimeType: "image/jpeg", data: "BBBB" },
  ];
  expect(agyPrompt(lone)).toEqual(sent);
  expect(agyOpening(lone)).toEqual({ earlier: 0, history: "", prompt: sent });
  expect(agyPrompt([])).toEqual([]);
  expect(agyOpening([])).toEqual({ earlier: 0, history: "", prompt: [] });
  expect(agyPrompt([user("")])).toEqual([]);
});

test("a new session holds the earlier messages in its system prompt, by role, with tool calls and results, thinking left out and each picture numbered, and its first prompt is the newest message with those pictures after it", () => {
  const messages: WireMessage[] = [
    note("A new day began."),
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
  expect(EARLIER_MESSAGES_OPEN).toBe("# The conversation so far\n\nYou are partway through this conversation. Its messages so far, oldest first, with your own as the assistant's:\n\n");
  expect(EARLIER_MESSAGES_CLOSE).toBe("\nThe next message carries it on.");
  expect(EARLIER_PICTURES).toBe("The pictures in the conversation so far, by the number it gives each:");
  expect(pictureMark(2)).toBe("[picture 2]");
  expect(agyOpening(messages)).toEqual({
    earlier: 5,
    history: [
      "# The conversation so far",
      "",
      "You are partway through this conversation. Its messages so far, oldest first, with your own as the assistant's:",
      "",
      '<message from="system">',
      "A new day began.",
      "</message>",
      '<message from="user">',
      "what is in the folder?",
      "[picture 1]",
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
      "[picture 2]",
      "</tool_result>",
      "</message>",
      '<message from="assistant">',
      "Two files.",
      "</message>",
      "",
      "The next message carries it on.",
    ].join("\n"),
    prompt: [
      { type: "text", text: `thanks\nand now?\n\n${EARLIER_PICTURES}\n[picture 1]` },
      { type: "image", mimeType: "image/png", data: "AAAA" },
      { type: "text", text: "[picture 2]" },
      { type: "image", mimeType: "image/jpeg", data: "BBBB" },
    ],
  });
});

test("one earlier message goes in the system prompt and the newest alone is the prompt", () => {
  expect(agyOpening([
    { role: "assistant", content: [{ type: "text", text: "Good morning." }] },
    user("morning"),
  ])).toEqual({
    earlier: 1,
    history: `${EARLIER_MESSAGES_OPEN}<message from="assistant">\nGood morning.\n</message>\n${EARLIER_MESSAGES_CLOSE}`,
    prompt: [{ type: "text", text: "morning" }],
  });
});

test("a note after the newest user message goes along after it, and the user's message stays the newest, in a new session and in one that goes on", () => {
  const messages = [user("hello"), { role: "assistant" as const, content: [{ type: "text" as const, text: "hi" }] }, user("again please"), note("Write your reply again.")];
  expect(agyOpening(messages)).toEqual({
    earlier: 2,
    history: `${EARLIER_MESSAGES_OPEN}<message from="user">\nhello\n</message>\n<message from="assistant">\nhi\n</message>\n${EARLIER_MESSAGES_CLOSE}`,
    prompt: [{ type: "text", text: "again please\n\nWrite your reply again." }],
  });
  expect(agyPrompt(messages.slice(2))).toEqual([{ type: "text", text: "again please\n\nWrite your reply again." }]);
  expect(agyPrompt([note("Ada is on holiday."), ...messages.slice(2)])).toEqual([
    { type: "text", text: `${ADDED_MESSAGES_OPEN}<message from="system">\nAda is on holiday.\n</message>\n${ADDED_MESSAGES_CLOSE}again please\n\nWrite your reply again.` },
  ]);
});

test("when the newest message is not the user's, every message is earlier, and the prompt says the conversation goes on, or carries a note that came after them", () => {
  const messages: WireMessage[] = [user("hello"), { role: "assistant", content: [{ type: "text", text: "hi" }, PNG] }];
  expect(GOES_ON).toBe("The conversation goes on from here.");
  expect(agyOpening(messages)).toEqual({
    earlier: 2,
    history: `${EARLIER_MESSAGES_OPEN}<message from="user">\nhello\n</message>\n<message from="assistant">\nhi\n[picture 1]\n</message>\n${EARLIER_MESSAGES_CLOSE}`,
    prompt: [{ type: "text", text: `${GOES_ON}\n\n${EARLIER_PICTURES}\n[picture 1]` }, { type: "image", mimeType: "image/png", data: "AAAA" }],
  });
  expect(agyOpening([...messages.slice(0, 1), { role: "assistant", content: [{ type: "text", text: "hi" }] }, note("Time to wake.")]).prompt).toEqual([{ type: "text", text: "Time to wake." }]);
  expect(agyOpening([{ role: "assistant", content: [{ type: "text", text: "Good morning." }] }])).toEqual({
    earlier: 1,
    history: `${EARLIER_MESSAGES_OPEN}<message from="assistant">\nGood morning.\n</message>\n${EARLIER_MESSAGES_CLOSE}`,
    prompt: [{ type: "text", text: GOES_ON }],
  });
});

test("messages a session has not seen yet are written out as added since its last reply, pictures in place, before the newest", () => {
  const messages: WireMessage[] = [
    note("Ada is on holiday."),
    { role: "user", content: [{ type: "text", text: "look" }, PNG] },
    { role: "assistant", content: [{ type: "text", text: "nice" }] },
    user("where are you?"),
  ];
  expect(agyPrompt(messages)).toEqual([
    { type: "text", text: `${ADDED_MESSAGES_OPEN}<message from="system">\nAda is on holiday.\n</message>\n<message from="user">\nlook` },
    { type: "image", mimeType: "image/png", data: "AAAA" },
    { type: "text", text: `</message>\n<message from="assistant">\nnice\n</message>\n${ADDED_MESSAGES_CLOSE}where are you?` },
  ]);
  expect(agyPrompt(messages.slice(3))).toEqual([{ type: "text", text: "where are you?" }]);
  expect(ADDED_MESSAGES_OPEN).toBe("These messages were added to this conversation since your last reply, oldest first:\n\n");
  expect(ADDED_MESSAGES_CLOSE).toBe("\nThe conversation goes on from here.\n\n");
});
