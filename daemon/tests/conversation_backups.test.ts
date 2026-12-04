import { expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { initializeDatabase } from "../src/storage/database.ts";
import { databasePath, readState, writeState } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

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
  const kept = [
    `ada/threads/main/backups/active.jsonl.quarantine.${STAMP}`,
    "ada/threads/backups/active.jsonl",
    "ada/threads/main/backups/notes.json",
    `ada/threads/main/active.jsonl.${STAMP}`,
    `ada/threads/main/backups/active.jsonl.2026-11-24T12:00:00.000Z`,
    "ada/notes.json",
  ];
  for (const path of [...gone, ...kept]) writeState(data, path, "a line\n", "ada");

  const said = spyOn(console, "info").mockImplementation(() => {});
  try {
    initializeDatabase(data);
    initializeDatabase(data);
    writeState(data, `bea/threads/main/backups/active.jsonl.${STAMP}`, "a line\n", "bea");
    initializeDatabase(data);
    expect(said.mock.calls.map((call) => String(call[0]))).toEqual([
      `shore: removed 4 old copies of conversations from ${databasePath(data)}, which Shore no longer keeps`,
      `shore: removed 1 old copies of conversations from ${databasePath(data)}, which Shore no longer keeps`,
    ]);
  } finally {
    said.mockRestore();
  }
  expect(gone.map((path) => readState(data, path))).toEqual(gone.map(() => undefined));
  expect(kept.map((path) => readState(data, path))).toEqual(kept.map(() => "a line\n"));
});
