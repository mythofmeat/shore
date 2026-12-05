import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { initializeDatabase } from "../src/storage/database.ts";
import { keepLeftovers } from "../src/storage/legacy_state.ts";
import { withStorage } from "../src/storage/store.ts";
import { leftover, legacyLines, legacyRow, legacyStateKept } from "./support/legacy_state.ts";
import { testTmp } from "./support/tmp.ts";

function install(): string {
  const data = testTmp(`legacy-state-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

const keep = (data: string): number => withStorage(data, (db) => keepLeftovers(db, data));

const tables = (data: string): string[] => withStorage(data, (db) => (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'state_*' ORDER BY name").all() as { name: string }[]).map((row) => row.name));
const migrations = (data: string): string[] => withStorage(data, (db) => (db.query("SELECT name FROM migrations ORDER BY name").all() as { name: string }[]).map((row) => row.name));

test("a fresh install never has the imitated filesystem, and says nothing about it", () => {
  const data = install();
  expect(tables(data)).toEqual([]);
  expect(legacyStateKept(data)).toBe(false);
  expect(migrations(data)).toEqual([
    "shore/archived-pictures-by-root-with-workspace",
    "shore/claude-agent-calls-from-before-its-subscription-default",
    "shore/images-out-of-database",
    "shore/thread-files-became-pins",
    "shore/wake-calls-from-when-they-were-recorded-as-heartbeats",
    "shore/wake-events-and-transcripts-from-when-they-were-filed-under-heartbeat",
  ]);
  initializeDatabase(data);
});

test("an older release's files that nothing reads any more are kept as files, a file already there is kept, and its own migration marks are not", () => {
  const data = install();
  legacyRow(data, "shore/an-old-migration", "done");
  legacyRow(data, "legacy/conflicts/history/x", '{"row":1}', "ada");
  legacyLines(data, "ada/notes.jsonl", "ada", [{ text: "one\n" }, { text: "two\n" }]);
  legacyRow(data, "ada/kept.json", "from the database", "ada");
  mkdirSync(join(data, "old-stored-files", "ada"), { recursive: true });
  writeFileSync(join(data, "old-stored-files", "ada", "kept.json"), "already there");

  expect(keep(data)).toBe(3);

  expect([leftover(data, "legacy/conflicts/history/x"), leftover(data, "ada/notes.jsonl"), leftover(data, "ada/kept.json"), leftover(data, "shore/an-old-migration")]).toEqual(['{"row":1}', "one\ntwo\n", "already there", undefined]);
});

test("files that nothing reads can't be kept where the folder for them is a file", () => {
  const data = install();
  legacyRow(data, "ada/notes.json", "untouched", "ada");
  writeFileSync(join(data, "old-stored-files"), "not a folder");

  expect(() => keep(data)).toThrow();
});
