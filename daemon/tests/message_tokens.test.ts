import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { assemblePrompt, estimateMessageTokens, messageBudgetFor, nearMessageBudget } from "../src/engine/prompt.ts";
import { estimateTokens, withSafetyMargin } from "../src/engine/tokens.ts";
import type { Message } from "../src/engine/types.ts";
import { modelCopyPath } from "../src/llm/images.ts";
import { Texts } from "../src/texts/texts.ts";
import { transparentPng } from "./support/test_images.ts";
import { testTmp } from "./support/tmp.ts";

const UNREADABLE_PICTURE = 4784;

function said(extra: Partial<Message> = {}): Message {
  return { msg_id: "m", role: "user", content: "hello there", images: [], content_blocks: [{ type: "text", text: "hello there" }], timestamp: "2026-10-30T12:00:00.000Z", ...extra };
}

test("a message's size counts its words and each picture attached to it, a picture Shore can't measure at the most one can cost", () => {
  const lamp = { path: "/nowhere/lamp.png" };
  expect(estimateMessageTokens(said())).toBe(4);
  expect(estimateMessageTokens(said({ images: [lamp] }))).toBe(4 + UNREADABLE_PICTURE);
  expect(estimateMessageTokens(said({ images: [lamp, { path: "/nowhere/door.png" }] }))).toBe(4 + 2 * UNREADABLE_PICTURE);
});

test("a tool's sound or video counts a token for each 500 of its bytes, rounded up", () => {
  const sound = (bytes: number): Message => said({ content: "", content_blocks: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "media", source: { type: "base64", media_type: "audio/mpeg", data: Buffer.alloc(bytes).toString("base64") } }] }] });
  expect([estimateMessageTokens(sound(500)), estimateMessageTokens(sound(501)), estimateMessageTokens(sound(1500))]).toEqual([1, 2, 3]);
});

test("a file attached that isn't a picture costs nothing as a picture", () => {
  expect(estimateMessageTokens(said({ images: [{ path: "/nowhere/notes.png", file: true }] }))).toBe(4);
});

test("a picture embedded in a message's text, or riding on a tool's result, isn't counted again as an attachment", () => {
  expect(estimateMessageTokens(said({ images: [{ path: "/nowhere/lamp.png", embed: "![[lamp.png]]" }] }))).toBe(4);
  expect(estimateMessageTokens(said({ images: [{ path: "/nowhere/lamp.png", embed: "![[lamp.png]]" }, { path: "/nowhere/door.png" }] }))).toBe(4 + UNREADABLE_PICTURE);
  const result = said({ content: "", content_blocks: [{ type: "tool_result", tool_use_id: "t", content: "done" }], images: [{ path: "/nowhere/lamp.png" }] });
  expect(estimateMessageTokens(result)).toBe(2);
});

test("a message's size counts the name and input of each tool it calls, what a tool returned however it is laid out, a picture sent inline, and nothing for hidden thinking", () => {
  const call = said({ role: "assistant", content: "", content_blocks: [{ type: "tool_use", id: "t", name: "read", input: { file_path: "notes/lamp.md" } }] });
  expect(estimateMessageTokens(call)).toBe(estimateTokens("read") + estimateTokens(JSON.stringify({ file_path: "notes/lamp.md" })));
  const result = said({ content: "", content_blocks: [{ type: "tool_result", tool_use_id: "t", content: [{ type: "text", text: "found it" }, { type: "text", text: "and more" }] }] });
  expect(estimateMessageTokens(result)).toBe(2 * estimateTokens("found it"));
  const hidden = said({ role: "assistant", content: "hi", content_blocks: [{ type: "redacted_thinking", data: "x".repeat(400) }, { type: "text", text: "hi" }] });
  expect(estimateMessageTokens(hidden)).toBe(estimateTokens("hi"));
  const inline = said({ content: "", content_blocks: [{ type: "image", source: { type: "base64", media_type: "image/png", data: transparentPng(56, 28).toString("base64") } }] });
  expect(estimateMessageTokens(inline)).toBe(2);
});

test("an attached picture is counted by the copy made for the model when there is one, then by the bytes it carries, then by its file", async () => {
  const dir = testTmp(`message-tokens-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const large = join(dir, "large.png");
  await writeFile(large, transparentPng(280, 280));
  const copy = modelCopyPath(large, "image/png") ?? "";
  await mkdir(dirname(copy), { recursive: true });
  await writeFile(copy, transparentPng(56, 28));
  expect(estimateMessageTokens(said({ images: [{ path: large }] }))).toBe(4 + 2);

  const small = join(dir, "small.png");
  await writeFile(small, transparentPng(56, 28));
  expect(estimateMessageTokens(said({ images: [{ path: small, data: "" }] }))).toBe(4 + 2);
  expect(estimateMessageTokens(said({ images: [{ path: small, data: "A" }] }))).toBe(4 + UNREADABLE_PICTURE);
});

test("a conversation is near its budget once its newest messages reach nine tenths of it", () => {
  const four = said();
  const three = said({ content: "eight ch", content_blocks: [{ type: "text", text: "eight ch" }] });
  expect([estimateMessageTokens(four), estimateMessageTokens(three)]).toEqual([4, 3]);
  expect(nearMessageBudget([], 40)).toBe(false);
  expect(nearMessageBudget([...Array.from({ length: 8 }, () => four), three], 40)).toBe(false);
  expect(nearMessageBudget(Array.from({ length: 9 }, () => four), 40)).toBe(true);
});

test("the room left for messages keeps a tenth back, and is none when the system prompt and reply already fill the context", () => {
  expect([withSafetyMargin(100), withSafetyMargin(0), withSafetyMargin(-5)]).toEqual([90, 0, 0]);
  const system = [{ label: "soul", content: "x".repeat(320) }];
  expect(messageBudgetFor(system, 1_100, 900)).toBe(90);
  expect(messageBudgetFor(system, 900, 900)).toBe(0);
});

test("a time that isn't RFC 3339 gets no time marker, even one Date can read", () => {
  const opened = (timestamp: string) => assemblePrompt({ texts: new Texts(), character_name: "ada", display_name: "sam", sections: [], has_prior_context: false, messages: [said({ timestamp })], user_timestamp_mode: "always" }, "UTC").messages[0]?.content;
  expect([opened("2026-11-01T09:00:00"), opened("2026-11-01T09:00:00Z")]).toEqual(["hello there", "[Sunday 2026-11-01 · 9:00 AM]\n\nhello there"]);
});

test("a message from before content blocks starts the prompt like any message the user wrote", () => {
  const messages = [
    said({ msg_id: "u", content: "from before blocks", content_blocks: [] }),
    said({ msg_id: "a", role: "assistant", content: "hello again", content_blocks: [{ type: "text", text: "hello again" }], timestamp: "2026-10-30T12:01:00.000Z" }),
  ];
  const prompt = assemblePrompt({ texts: new Texts(), character_name: "ada", display_name: "sam", sections: [], has_prior_context: false, messages, user_timestamp_mode: "never" }, "UTC");
  expect(prompt.messages.map((message) => [message.role, message.content])).toEqual([["user", "from before blocks"], ["assistant", "hello again"]]);
});
