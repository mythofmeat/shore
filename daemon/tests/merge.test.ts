import { describe, expect, test } from "bun:test";

import { mergeToolLoopMessages, toolLoopGroups, turnMsgIds } from "../src/engine/merge.ts";
import type { ContentBlock, ImageRef, Message, Role } from "../src/engine/types.ts";

const text = (value: string): ContentBlock => ({ type: "text", text: value });
const use = (id: string): ContentBlock => ({ type: "tool_use", id, name: "activity", input: {} });
const result = (id: string): ContentBlock => ({ type: "tool_result", tool_use_id: id, content: `result of ${id}` });
const picture = (path: string): ImageRef => ({ path });

function said(id: string, role: Role, blocks: ContentBlock[], extra: Partial<Message> = {}): Message {
  return { msg_id: id, role, content: id, images: [], content_blocks: blocks, timestamp: `2026-10-30T12:00:0${id.at(-1) ?? "0"}Z`, ...extra };
}

const ids = (groups: Message[][]): string[][] => groups.map((group) => group.map((message) => message.msg_id));

describe("grouping a tool loop", () => {
  test("a reply that called tools takes in each round's results and the reply that closes it, and stops at the next turn", () => {
    const history = [
      said("q1", "user", [text("go")]),
      said("a1", "assistant", [use("t1")]),
      said("r1", "user", [result("t1")]),
      said("a2", "assistant", [use("t2")]),
      said("r2", "user", [result("t2")]),
      said("a3", "assistant", [text("done")]),
      said("q2", "user", [text("again")]),
      said("a4", "assistant", [text("hi")]),
      said("q3", "user", [text("and?")]),
    ];
    expect(ids(toolLoopGroups(history))).toEqual([["q1"], ["a1", "r1", "a2", "r2", "a3"], ["q2"], ["a4"], ["q3"]]);
    expect(turnMsgIds(history, "r2")).toEqual(["a1", "r1", "a2", "r2", "a3"]);
    expect(turnMsgIds(history, "q2")).toEqual(["q2"]);
    expect(turnMsgIds(history, "gone")).toEqual(["gone"]);
  });

  test("a loop ends at a user's words, even an empty one, a second plain reply stands alone, and stray results are left out", () => {
    expect(ids(toolLoopGroups([
      said("a1", "assistant", [use("t1")]),
      said("r1", "user", [result("t1")]),
      said("q1", "user", [text("stop")]),
      said("a2", "assistant", [text("ok")]),
    ]))).toEqual([["a1", "r1"], ["q1"], ["a2"]]);
    expect(ids(toolLoopGroups([
      said("a1", "assistant", [use("t1")]),
      said("r1", "user", [result("t1")]),
      said("a2", "assistant", [text("done")]),
      said("a3", "assistant", [text("and more")]),
      said("r9", "user", [result("t9")]),
    ]))).toEqual([["a1", "r1", "a2"], ["a3"]]);
    expect(ids(toolLoopGroups([said("a1", "assistant", [use("t1")]), said("a2", "assistant", [use("t2")])]))).toEqual([["a1", "a2"]]);
    expect(ids(toolLoopGroups([said("a1", "assistant", [use("t1")]), said("q1", "user", [])]))).toEqual([["a1"], ["q1"]]);
  });
});

describe("merging a tool loop into one reply", () => {
  test("each call is followed by its own result, blank text is dropped, and the closing reply's blocks come last", () => {
    const [merged] = mergeToolLoopMessages([
      said("a1", "assistant", [text("  looking  "), use("t1"), use("t2"), text("   ")]),
      said("r1", "user", [result("t2"), result("t1")]),
      said("a2", "assistant", [use("t3")]),
      said("r2", "user", [result("t3")]),
      said("a3", "assistant", [text(" found it "), text("")]),
    ]);
    expect(merged?.content_blocks).toEqual([text("  looking  "), use("t1"), result("t1"), use("t2"), result("t2"), use("t3"), result("t3"), text(" found it "), text("")]);
    expect(merged?.content).toBe("looking\nfound it");
    expect(merged?.msg_id).toBe("a3");
    expect(merged?.timestamp).toBe("2026-10-30T12:00:03Z");
  });

  test("a loop the user cut off is named for its last call and carries that reply's details, and calls with no results stand alone", () => {
    const details = { alt_index: 1, alt_count: 2, provider_key: "anthropic", model: "claude-lamp", origin: "autonomous", version: "v2", attempt: "at2" } as const;
    const [merged] = mergeToolLoopMessages([
      said("a1", "assistant", [use("t1")], { provider_key: "openai", model: "gpt", origin: "assistant_reply" }),
      said("r1", "user", [result("t1")]),
      said("a2", "assistant", [use("t2")], details),
    ]);
    expect(merged).toStrictEqual({
      msg_id: "a2", role: "assistant", content: "", images: [], content_blocks: [use("t1"), result("t1"), use("t2")],
      timestamp: "2026-10-30T12:00:02Z", ...details,
    });
    const [plain] = mergeToolLoopMessages([said("a1", "assistant", [use("t1")]), said("a2", "assistant", [use("t2")])]);
    expect(plain).toStrictEqual({ msg_id: "a2", role: "assistant", content: "", images: [], content_blocks: [use("t1"), use("t2")], timestamp: "2026-10-30T12:00:02Z" });
  });

  test("the merged reply shows each reply's pictures once and none of the results'", () => {
    const [merged] = mergeToolLoopMessages([
      said("a1", "assistant", [use("t1")], { images: [picture("/lamp.png")] }),
      said("r1", "user", [result("t1")], { images: [picture("/result.png")] }),
      said("a2", "assistant", [text("here")], { images: [picture("/lamp.png"), picture("/moon.png")] }),
    ]);
    expect(merged?.images).toEqual([picture("/lamp.png"), picture("/moon.png")]);
  });

  test("a reply that called no tools, and a user's turn, are passed on as they are", () => {
    const plain = said("a1", "assistant", [text("   "), text("hello")], { shown_later: "[wake]", alt_count: 1 });
    const asked = said("q1", "user", [text("hi")]);
    const merged = mergeToolLoopMessages([asked, plain]);
    expect(merged[0]).toBe(asked);
    expect(merged[1]).toBe(plain);
  });
});
