import { expect, test } from "bun:test";

import type { ServerMessage } from "../src/protocol/server.ts";
import type { ContentBlock } from "../src/protocol/types.ts";
import { contentForClient, MULTIMODAL_TOOL_RESULTS } from "../src/swp/content_projection.ts";

const picture: ContentBlock = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
const placeholder = "[Image attached: image/png; this client does not support structured image results]";
const call: ContentBlock = { type: "tool_use", id: "t1", name: "look", input: {} };
const result = (content: string | ContentBlock[]): ContentBlock => ({ type: "tool_result", tool_use_id: "t1", content: content as never });
const mixed: ContentBlock[] = [
  { type: "text", text: "found" },
  picture,
  call,
  result("inner words"),
  result([{ type: "text", text: "deeper" }, picture]),
  { type: "text", text: "done" },
];

const newMessage = (blocks: ContentBlock[], alternatives?: ContentBlock[][]): ServerMessage => ({
  type: "new_message", revision: 1, msg_id: "a1", role: "assistant", content: "", images: [], content_blocks: blocks, timestamp: "2026-11-29T09:00:00Z",
  ...(alternatives === undefined ? {} : { alternatives: alternatives.map((content_blocks) => ({ content: "", images: [], content_blocks, timestamp: "2026-11-29T09:00:00Z" })) }),
});
const streamEnd = (terminal: ContentBlock[] | null | undefined): ServerMessage => ({
  type: "stream_end", content: "", metadata: {} as never, is_final: true, ...(terminal === undefined ? {} : { terminal_content_blocks: terminal }),
});
const blocksOf = (message: ServerMessage): unknown => message.type === "new_message" ? message.content_blocks : message.type === "stream_end" ? message.terminal_content_blocks : undefined;

test("a client that takes structured tool results gets every message as it was sent", () => {
  const message = newMessage([picture, result([picture])]);
  expect(contentForClient(message, [MULTIMODAL_TOOL_RESULTS])).toBe(message);
});

test("no client is sent a tool's sound or video, in a message, an alternative or a history, and messages without any pass as they are", () => {
  const sound: ContentBlock = { type: "media", source: { type: "base64", media_type: "audio/mpeg", data: "SUQz" } };
  const heard = newMessage([call, result([{ type: "text", text: "song.mp3" }, sound]), result("plain"), sound], [[result([sound])]]);
  expect(contentForClient(heard, [MULTIMODAL_TOOL_RESULTS])).toEqual(newMessage([call, result([{ type: "text", text: "song.mp3" }]), result("plain")], [[result([])]]));
  expect(blocksOf(contentForClient(newMessage([result([sound])]), []))).toEqual([result("")]);
  const quiet = newMessage([call], [[result([picture])]]);
  expect(contentForClient(quiet, [MULTIMODAL_TOOL_RESULTS])).toBe(quiet);
  expect(contentForClient(newMessage([call], [[result([sound])]]), [MULTIMODAL_TOOL_RESULTS])).toMatchObject({ alternatives: [{ content_blocks: [result([])] }] });
  const history = (blocks: ContentBlock[]) => ({ type: "history", messages: [{ ...newMessage([call]), type: undefined }, { ...newMessage(blocks), type: undefined }], config: {}, revision: 1 }) as unknown as ServerMessage;
  const plain = history([result([picture])]);
  expect(contentForClient(plain, [MULTIMODAL_TOOL_RESULTS])).toBe(plain);
  expect(contentForClient(history([result([sound])]), [MULTIMODAL_TOOL_RESULTS])).toMatchObject({ messages: [{ content_blocks: [call] }, { content_blocks: [result([])] }] });
  const ended = streamEnd([call]);
  expect(contentForClient(ended, [MULTIMODAL_TOOL_RESULTS])).toBe(ended);
});

test("for any other client, a picture becomes a line saying one is attached, and a tool result made of blocks becomes their text, one per line, leaving out what has no text", () => {
  const projected = contentForClient(newMessage([result(mixed), picture, call, result("plain")]), []);
  expect(blocksOf(projected)).toEqual([
    result(`found\n${placeholder}\ninner words\ndeeper\n${placeholder}\ndone`),
    { type: "text", text: placeholder },
    call,
    result("plain"),
  ]);
});

test("each alternative of a new message, and each message of a history, is projected the same way", () => {
  const projected = contentForClient(newMessage([picture], [[picture], [call]]), []);
  expect(projected).toMatchObject({ alternatives: [{ content_blocks: [{ type: "text", text: placeholder }] }, { content_blocks: [call] }] });
  const history = { type: "history", messages: [{ ...newMessage([picture]), type: undefined }], config: {}, revision: 1 } as unknown as ServerMessage;
  expect(contentForClient(history, [])).toMatchObject({ messages: [{ content_blocks: [{ type: "text", text: placeholder }] }] });
});

test("the end of a stream is projected only when it carries blocks, and other messages pass as they are", () => {
  expect(blocksOf(contentForClient(streamEnd([picture]), []))).toEqual([{ type: "text", text: placeholder }]);
  for (const message of [streamEnd(null), streamEnd(undefined), { type: "ping" } as ServerMessage]) expect(contentForClient(message, [])).toBe(message);
});
