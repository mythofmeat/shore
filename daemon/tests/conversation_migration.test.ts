import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { conversationMark, conversationOf, readConversation } from "../src/storage/conversations.ts";
import { databasePath } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";
import { leftover, legacyLines, legacyRow, readLegacyRow } from "./support/legacy_state.ts";

function install(): string {
  const data = testTmp(`conversation-migration-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

function logged(run: () => void): string[] {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    run();
    return info.mock.calls.map((call) => String(call[0])).filter((line) => !line.includes("used to imitate"));
  } finally {
    info.mockRestore();
  }
}

test("starting moves each thread's conversation, kept as one row or as lines, into the conversation tables, leaves other rows, and says so once", () => {
  const data = install();
  legacyRow(data, "ada/threads/main/active.jsonl", '{"msg_id":"a"}\n{"msg_id":"b"}\n', "ada");
  legacyLines(data, "ada/threads/side/active.jsonl", "ada", [{ text: '{"msg_id":"c"}\n' }, { text: '{"msg_id":"d"}' }]);
  const kept = ["ada/threads/main/active.jsonl.old", "ada/threads/main/nested/active.jsonl", "bea/threads/main/active.jsonl"];
  for (const path of kept) legacyRow(data, path, "untouched", "ada");

  expect(logged(() => initializeDatabase(data))).toEqual([`shore: moved 2 conversations in ${databasePath(data)} into tables of their own`]);

  expect(readConversation(conversationOf(data, "ada", "main"))).toBe('{"msg_id":"a"}\n{"msg_id":"b"}\n');
  expect(readConversation(conversationOf(data, "ada", "side"))).toBe('{"msg_id":"c"}\n{"msg_id":"d"}');
  expect(conversationMark(conversationOf(data, "ada", "side"))?.last).toBe(1);
  expect(["ada/threads/main/active.jsonl", "ada/threads/side/active.jsonl"].map((path) => readLegacyRow(data, path))).toEqual([undefined, undefined]);
  expect(kept.map((path) => leftover(data, path))).toEqual(kept.map(() => "untouched"));
  expect(readConversation(conversationOf(data, "bea", "main"))).toBeUndefined();

  expect(logged(() => initializeDatabase(data))).toEqual([]);
  legacyRow(data, "ada/threads/other/active.jsonl", "", "ada");
  expect(logged(() => initializeDatabase(data))).toEqual([`shore: moved 1 conversations in ${databasePath(data)} into tables of their own`]);
  expect(readConversation(conversationOf(data, "ada", "other"))).toBe("");
});
