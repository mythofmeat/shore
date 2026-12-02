import { describe, expect, test } from "bun:test";

import { coalesceToolResults } from "../src/llm/tool_result_messages.ts";
import type { WireMessage } from "../src/llm/types.ts";

const result = (id: string) => ({ type: "tool_result" as const, tool_use_id: id, content: "ok" });
const text = (t: string) => ({ type: "text" as const, text: t });
const user = (content: WireMessage["content"], extra: Partial<WireMessage> = {}): WireMessage => ({ role: "user", content, ...extra });
const assistant = (content: WireMessage["content"]): WireMessage => ({ role: "assistant", content });

describe("tool results split across user turns", () => {
  test("two user turns that both carry results become one, in order, with the later turn's tail", () => {
    const merged = coalesceToolResults([
      assistant([text("calling")]),
      user([result("a")], { provider_key: "p", transient_tail: 1 }),
      user([result("b"), text("note")], { transient_tail: 1 }),
      user([result("c")]),
    ]);
    expect(merged).toStrictEqual([
      assistant([text("calling")]),
      { role: "user", provider_key: "p", content: [result("a"), result("b"), text("note"), result("c")], transient_tail: 0 },
    ]);
  });

  test("the later turn's tail is kept when it has one", () => {
    const merged = coalesceToolResults([user([result("a")]), user([result("b"), text("now")], { transient_tail: 1 })]);
    expect(merged).toStrictEqual([{ role: "user", content: [result("a"), result("b"), text("now")], transient_tail: 1 }]);
  });

  test("a user turn without results, before or after one with them, stays its own turn", () => {
    const before = [user([text("hi")]), user([result("a")])];
    const after = [user([result("a")]), user([text("hi")])];
    expect(coalesceToolResults(before)).toStrictEqual(before);
    expect(coalesceToolResults(after)).toStrictEqual(after);
  });

  test("a reply after a turn of results is never folded into it, and a first turn stands alone", () => {
    const turns = [user([result("a")]), assistant([text("done")]), user([result("b")])];
    expect(coalesceToolResults(turns)).toStrictEqual(turns);
    expect(coalesceToolResults([user([result("a")])])).toStrictEqual([user([result("a")])]);
  });
});
