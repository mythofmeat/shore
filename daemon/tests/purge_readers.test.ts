import { expect, test } from "bun:test";

import { findReaders, textNeedles, type PurgedSpan } from "../src/commands/purge_readers.ts";
import type { ContentBlock, Message } from "../src/engine/types.ts";

const at = (minute: number, second = 0, ms = 0): string => new Date(Date.UTC(2026, 11, 9, 12, minute, second, ms)).toISOString();
const LONG = "The keeper's log says the lamp was lit at dusk and left burning";

function said(msg_id: string, timestamp: string, blocks: ContentBlock[], content = ""): Message {
  return { msg_id, role: "assistant", content, images: [], content_blocks: blocks, timestamp };
}

const ask = (id: string, timestamp: string, input: unknown, name = "bash"): Message => said(id, timestamp, [{ type: "tool_use", id: `t-${id}`, name, input }]);
const answer = (id: string, timestamp: string, of: string, content: string | ContentBlock[]): Message => ({ ...said(id, timestamp, [{ type: "tool_result", tool_use_id: `t-${of}`, content }]), role: "user" });

function span(messages: Message[], from: string, to: string, ids = messages.map((message) => message.msg_id)): PurgedSpan {
  return { thread: "main", ids, messages, from: Date.parse(from), to: Date.parse(to) };
}

test("the words looked for are the first forty characters of each long line of what was purged, its thinking, tool calls, results and other responses, up to four hundred", () => {
  const forty = "x".repeat(40);
  const message: Message = {
    ...said("m1", at(0), [
      { type: "thinking", thinking: `I should look in the ledger for the entry about the storm\nshort` },
      { type: "tool_use", id: "t1", name: "bash", input: { command: "grep -r 'the lighthouse keeper wrote this down' notes/" } },
      { type: "tool_result", tool_use_id: "t1", content: "  the lighthouse keeper wrote this down in May  " },
      { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "a result made of blocks that is long enough" }] },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "a".repeat(80) } },
      { type: "text", text: forty },
    ] as ContentBlock[], `${LONG}\n${"y".repeat(39)}`),
    alternatives: [{ content: "Another response that ran on for a good while", images: [], content_blocks: [], timestamp: at(0) }],
  };
  expect(textNeedles([message])).toEqual([
    "The keeper's log says the lamp was lit a",
    "I should look in the ledger for the entr",
    '{"command":"grep -r \'the lighthouse keep',
    "the lighthouse keeper wrote this down in",
    "a result made of blocks that is long eno",
    forty,
    "Another response that ran on for a good ",
  ]);
  const many = said("m2", at(0), [], Array.from({ length: 405 }, (_, n) => `${String(n).padStart(3, "0")} ${"z".repeat(40)}`).join("\n"));
  expect(textNeedles([many]).length).toBe(400);
});

test("a later tool call reads what was purged when it names a purged message or turn, looks at a time inside it, or quotes its words", () => {
  const purged = [said("m_gone", at(5, 30), [], LONG), ask("m_gone2", at(7), { command: "ls" }, "read")];
  const later = [
    ask("q_id", at(20), { sql: "select * from messages where id = 'm_gone'" }),
    ask("q_turn", at(21), { sql: "where turn = 'at_9'" }),
    ask("q_floor", at(22), { command: "log --at '2026-12-09 12:05'" }),
    ask("q_end", at(23), { command: "log --at 2026-12-09T12:07" }),
    ask("q_sydney", at(24), { command: "log --at '2026-12-09 23:06'" }),
    ask("q_offset", at(25), { command: "log --at 2026-12-09T17:06:00+0500" }),
    ask("q_shifted", at(26), { command: "log --at 2026-12-09T12:06:00+05:00" }),
    ask("q_out", at(27), { command: "log --at 2026-12-09T12:08 2026-12-09T12:04 2026-13-45T25:99" }),
    ask("q_text", at(28), { command: "cat notes.md" }), answer("q_text_r", at(28), "q_text", `notes:\n${LONG}`),
    ask("q_none", at(29), { command: "date" }), answer("q_none_r", at(29), "q_none", "Wed Dec 9"),
    answer("q_orphan", at(30), "nobody", LONG),
  ];
  const readers = findReaders([{ thread: "garden", messages: later }], [span(purged, at(5, 59, 900), at(7), ["m_gone", "m_gone2", "at_9"])], "Australia/Sydney");
  expect(readers.map((reader) => [reader.msg_id, reader.matched])).toEqual([
    ["q_id", "id"], ["q_turn", "id"], ["q_floor", "time"], ["q_end", "time"], ["q_sydney", "time"], ["q_offset", "time"], ["q_text", "text"],
  ]);
  expect(readers[0]).toEqual({ thread: "garden", msg_id: "q_id", at: at(20), tool: "bash", matched: "id" });
});

test("only turns from the purge on are looked at, never the purged messages themselves, and the list stops at a hundred", () => {
  const purged = [said("m_gone", at(10), [], LONG)];
  const asking = (id: string, timestamp: string): Message => ask(id, timestamp, { q: LONG });
  const threads = [{ thread: "main", messages: [asking("before", at(9, 59)), asking("same", at(10)), { ...asking("m_gone", at(10)) }, asking("after", at(11))] }];
  expect(findReaders(threads, [span(purged, at(10), at(10))], "UTC").map((reader) => reader.msg_id)).toEqual(["same", "after"]);
  const flood = { thread: "main", messages: Array.from({ length: 120 }, (_, n) => asking(`q${String(n)}`, at(12))) };
  expect(findReaders([flood, { thread: "other", messages: [asking("late", at(13))] }], [span(purged, at(10), at(10))], "UTC").length).toBe(100);
  expect(findReaders(threads, [], "UTC")).toEqual([]);
});
