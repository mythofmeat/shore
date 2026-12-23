import { expect, test } from "bun:test";

import type { ContentBlock, Message } from "../src/engine/types.ts";
import { failedReplyBlocks, neverRan, unansweredToolResults } from "../src/handler/failed_reply.ts";

const at = "2026-12-09T10:00:00Z";
const said = (role: Message["role"], content_blocks: ContentBlock[]): Message => ({ msg_id: `m_${role}`, role, content: "", images: [], content_blocks, timestamp: at });
const call = (id: string): ContentBlock => ({ type: "tool_use", id, name: "read", input: {} });
const result = (id: string): ContentBlock => ({ type: "tool_result", tool_use_id: id, content: "ok" });

test("a failed reply holds what streamed after the last round it kept, without calls it never kept or blank text", () => {
  const thinking = (text: string): ContentBlock => ({ type: "thinking", thinking: text });
  const streamed: ContentBlock[] = [thinking("one"), call("t1"), thinking("two"), call("t2"), thinking("three"), call("t3"), { type: "text", text: " \n" }, { type: "text", text: "Hm" }];
  expect(failedReplyBlocks(streamed, [said("assistant", [thinking("one"), call("t1")]), said("user", [result("t1")]), said("assistant", [thinking("two"), call("t2")])]))
    .toEqual([thinking("three"), { type: "text", text: "Hm" }]);
  expect(failedReplyBlocks(streamed, [])).toEqual([thinking("one"), thinking("two"), thinking("three"), { type: "text", text: "Hm" }]);
  expect(failedReplyBlocks([], [])).toEqual([]);
});

test("each call a failed reply's rounds left unanswered is answered with why, in one message, and none is needed when all were answered", () => {
  const message = { msg_id: "m_cut", timestamp: at };
  expect(unansweredToolResults([said("assistant", [call("t1")]), said("user", [result("t1")]), said("assistant", [call("t2"), call("t3")])], "it failed", message)).toEqual([{
    msg_id: "m_cut",
    timestamp: at,
    role: "user",
    content: "it failed\nit failed",
    images: [],
    content_blocks: [
      { type: "tool_result", tool_use_id: "t2", content: "it failed", is_error: true },
      { type: "tool_result", tool_use_id: "t3", content: "it failed", is_error: true },
    ],
  }]);
  expect(unansweredToolResults([said("assistant", [call("t1")]), said("user", [result("t1")])], "it failed", message)).toEqual([]);
});

test("a call that was written but is in none of the rounds a failed reply kept never ran", () => {
  const written = (id: string) => ({ id, name: "bash", text: "{" });
  const rounds = [said("assistant", [{ type: "text", text: "Look." }, call("t1")]), said("user", [result("t1")])];
  expect(neverRan([written("t1"), written("t2"), written("t3")], rounds)).toEqual([written("t2"), written("t3")]);
  expect(neverRan([written("t1")], [])).toEqual([written("t1")]);
});
