import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { answeredIn, noteResponse, quotedPart, RESPONSES_FILE, takeResponses } from "../src/autonomy/feed_responses.ts";
import type { ContentBlock, Message } from "../src/engine/types.ts";
import { testTmp } from "./support/tmp.ts";

const AT = "2026-10-30T12:00:00.000Z";
const LINK = { thread: "lamp", msg_id: "s_1", feed: "lamp", at: AT, text: "Shall I buy oil?" };

function message(id: string, role: Message["role"], blocks: ContentBlock[] | string, over: Partial<Message> = {}): Message {
  const content_blocks: ContentBlock[] = typeof blocks === "string" ? [{ type: "text", text: blocks }] : blocks;
  return { msg_id: id, role, images: [], content_blocks, content: content_blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join(""), timestamp: AT, ...over };
}

const folder = () => mkdtempSync(testTmp("shore-feed-responses-"));

test("answers are kept for each scheduled conversation until its next wake takes them, the latest 50 of them", () => {
  const dir = folder();
  for (let n = 1; n <= 51; n += 1) noteResponse(dir, "lamp", { thread: "main", msg_id: `m_${String(n)}` });
  noteResponse(dir, "tide", { thread: "side", msg_id: "t_1" });
  const taken = takeResponses(dir, "lamp");
  expect([taken.length, taken[0]?.msg_id, taken.at(-1)?.msg_id]).toEqual([50, "m_2", "m_51"]);
  expect([takeResponses(dir, "lamp"), takeResponses(dir, "tide"), takeResponses(dir, "tide")]).toEqual([[], [{ thread: "side", msg_id: "t_1" }], []]);
});

test("a kept file that can't be read, isn't an object, or holds answers that aren't answers keeps none of them", () => {
  const kept = (content: string, feed = "lamp") => {
    const dir = folder();
    writeFileSync(join(dir, RESPONSES_FILE), content);
    return takeResponses(dir, feed);
  };
  expect([kept("{not json"), kept("null"), kept('"lamp"'), kept('[[{"thread":"main","msg_id":"m_1"}]]', "0")]).toEqual([[], [], [], []]);
  expect(kept('{"lamp":{"thread":"main","msg_id":"m_1"}}')).toEqual([]);
  expect(kept('{"lamp":[{"thread":"main","msg_id":"m_1"},{"thread":"main"},{"msg_id":"m_3"},{"thread":1,"msg_id":"m_4"},null,"m_5"]}')).toEqual([{ thread: "main", msg_id: "m_1" }]);
});

test("a quoted part is kept whole up to 4000 characters and cut with an ellipsis past that", () => {
  expect([quotedPart("🕯".repeat(4000)), quotedPart(`a${"🕯".repeat(4000)}`)]).toEqual(["🕯".repeat(4000), `a${"🕯".repeat(3999)}…`]);
});

test("an answer is found by its id with the character's last words before the user's next message, past her tool calls", () => {
  const said = message("u_1", "user", "Buy oil.", { responds_to: LINK });
  const thread = [
    message("u_0", "user", "hello"), message("a_0", "assistant", "hi"),
    said, message("a_1", "assistant", "Let me look."), message("a_2", "assistant", [{ type: "tool_use", id: "t", name: "bash", input: {} }]),
    message("r_1", "user", [{ type: "tool_result", tool_use_id: "t", content: "ok" }]), message("a_3", "assistant", "Bought."),
    message("a_4", "assistant", [{ type: "tool_use", id: "t2", name: "read", input: {} }]),
    message("u_2", "user", "thanks"), message("a_5", "assistant", "Any time."),
  ];
  expect(answeredIn("main", thread, "u_1")?.replied?.msg_id).toBe("a_3");
  expect(answeredIn("main", [said, message("a_1", "assistant", "First."), message("u_2", "user", "next")], "u_1")?.replied?.msg_id, "the reply right after it").toBe("a_1");
  expect(answeredIn("main", [said, message("a_1", "assistant", "Last.")], "u_1")?.replied?.msg_id, "the reply at the very end").toBe("a_1");
  expect(answeredIn("main", [said], "u_1")).toEqual({ thread: "main", said, replied: undefined });
  expect([answeredIn("main", thread, "u_0"), answeredIn("main", thread, "gone")]).toEqual([undefined, undefined]);
});
