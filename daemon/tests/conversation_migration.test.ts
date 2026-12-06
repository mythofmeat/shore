import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { adoptConversations } from "../src/storage/conversation_migration.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { conversationMark, conversationOf, readConversation } from "../src/storage/conversations.ts";
import { withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";
import { legacyLines, legacyRow, readLegacyRow } from "./support/legacy_state.ts";

function install(): string {
  const data = testTmp(`conversation-migration-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

const adopt = (data: string): void => withStorage(data, adoptConversations);

test("an older release's thread conversations, kept as one row or as lines, move into the conversation tables once, and other rows stay", () => {
  const data = install();
  legacyRow(data, "ada/threads/main/active.jsonl", '{"msg_id":"a"}\n{"msg_id":"b"}\n', "ada");
  legacyLines(data, "ada/threads/side/active.jsonl", "ada", [{ text: '{"msg_id":"c"}\n' }, { text: '{"msg_id":"d"}' }]);
  const kept = ["ada/threads/main/active.jsonl.old", "ada/threads/main/nested/active.jsonl", "bea/threads/main/active.jsonl"];
  for (const path of kept) legacyRow(data, path, "untouched", "ada");

  adopt(data);

  expect(readConversation(conversationOf(data, "ada", "main"))).toBe('{"msg_id":"a"}\n{"msg_id":"b"}\n');
  expect(readConversation(conversationOf(data, "ada", "side"))).toBe('{"msg_id":"c"}\n{"msg_id":"d"}');
  expect(conversationMark(conversationOf(data, "ada", "side"))?.last).toBe(1);
  expect(["ada/threads/main/active.jsonl", "ada/threads/side/active.jsonl"].map((path) => readLegacyRow(data, path))).toEqual([undefined, undefined]);
  expect(kept.map((path) => readLegacyRow(data, path))).toEqual(kept.map(() => "untouched"));
  expect(readConversation(conversationOf(data, "bea", "main"))).toBeUndefined();

  legacyRow(data, "ada/threads/other/active.jsonl", "", "ada");
  adopt(data);
  expect(readConversation(conversationOf(data, "ada", "other"))).toBe("");
  expect(readConversation(conversationOf(data, "ada", "main"))).toBe('{"msg_id":"a"}\n{"msg_id":"b"}\n');
  expect(kept.map((path) => readLegacyRow(data, path))).toEqual(kept.map(() => "untouched"));
});
