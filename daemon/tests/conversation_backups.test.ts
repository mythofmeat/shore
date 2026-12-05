import { shoreLog } from "../src/log.ts";
import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { initializeDatabase } from "../src/storage/database.ts";
import { databasePath } from "../src/storage/store.ts";
import { conversationOf, readConversation } from "../src/storage/conversations.ts";
import { readDocument } from "../src/storage/documents.ts";
import { testTmp } from "./support/tmp.ts";
import { leftover, legacyRow, readLegacyRow } from "./support/legacy_state.ts";

const STAMP = "2026-11-24T12-00-00-000Z";

test("starting removes the copies of conversations older versions kept, and nothing else, saying how many it removed and saying nothing once they are gone", () => {
  const data = testTmp(`conversation-backups-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const gone = [
    `ada/threads/main/backups/active.jsonl.${STAMP}`,
    `ada/threads/backups/backups/active.jsonl.${STAMP}`,
    `ada/backups/active.jsonl.${STAMP}`,
    `ada/threads/main/backups/deferred_edits.jsonl.${STAMP}`,
  ];
  const keptAsRows = [`ada/threads/main/active.jsonl.${STAMP}`, "ada/notes.json"];
  const keptAsFiles = [
    `ada/threads/main/backups/active.jsonl.quarantine.${STAMP}`,
    "ada/threads/main/backups/notes.json",
    `ada/threads/main/backups/active.jsonl.2026-11-24T12:00:00.000Z`,
  ];
  const keptAsConversation = "ada/threads/backups/active.jsonl";
  const kept = [...keptAsRows, ...keptAsFiles, keptAsConversation];
  for (const path of [...gone, ...kept]) legacyRow(data, path, "a line\n", "ada");

  const said = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    initializeDatabase(data);
    initializeDatabase(data);
    legacyRow(data, `bea/threads/main/backups/active.jsonl.${STAMP}`, "a line\n", "bea");
    initializeDatabase(data);
    expect(said.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("old copies of conversations"))).toEqual([
      `shore: removed 4 old copies of conversations from ${databasePath(data)}, which Shore no longer keeps`,
      `shore: removed 1 old copies of conversations from ${databasePath(data)}, which Shore no longer keeps`,
    ]);
  } finally {
    said.mockRestore();
  }
  expect(gone.map((path) => readLegacyRow(data, path))).toEqual(gone.map(() => undefined));
  expect(keptAsRows.map((path) => leftover(data, path))).toEqual(keptAsRows.map(() => "a line\n"));
  expect(keptAsFiles.map((path) => readDocument(join(data, path)))).toEqual(keptAsFiles.map(() => "a line\n"));
  expect(readConversation(conversationOf(data, "ada", "backups"))).toBe("a line\n");
});
