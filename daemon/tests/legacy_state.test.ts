import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { databasePath, withStorage } from "../src/storage/store.ts";
import { leftover, legacyLines, legacyPaths, legacyRow, legacyStateKept } from "./support/legacy_state.ts";
import { testTmp } from "./support/tmp.ts";

function install(): string {
  const data = testTmp(`legacy-state-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

function logged(run: () => void): string[] {
  const info = spyOn(shoreLog, "info").mockImplementation(() => {});
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    run();
    return [...info.mock.calls, ...warn.mock.calls].map((call) => String(call[0]));
  } finally {
    info.mockRestore();
    warn.mockRestore();
  }
}

const tables = (data: string): string[] => withStorage(data, (db) => (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'state_*' ORDER BY name").all() as { name: string }[]).map((row) => row.name));
const migrations = (data: string): string[] => withStorage(data, (db) => (db.query("SELECT name FROM migrations ORDER BY name").all() as { name: string }[]).map((row) => row.name));

test("a fresh install never has the imitated filesystem, and says nothing about it", () => {
  const data = install();
  expect(tables(data)).toEqual([]);
  expect(legacyStateKept(data)).toBe(false);
  expect(migrations(data)).toContain("shore/thread-files-became-pins");
});

test("once everything in the imitated filesystem has a place, a start keeps what nothing reads as files, keeps the migrations it recorded, and drops it, once", () => {
  const data = install();
  legacyRow(data, "shore/an-old-migration", "done");
  legacyRow(data, "legacy/conflicts/history/x", '{"row":1}', "ada");
  legacyLines(data, "ada/notes.jsonl", "ada", [{ text: "one\n" }, { text: "two\n" }]);
  legacyRow(data, "ada/kept.json", "from the database", "ada");
  mkdirSync(join(data, "old-stored-files", "ada"), { recursive: true });
  writeFileSync(join(data, "old-stored-files", "ada", "kept.json"), "already there");

  expect(logged(() => initializeDatabase(data))).toEqual([
    `shore: removed the filesystem ${databasePath(data)} used to imitate, now that what it held has a place of its own; 3 files nothing reads any more were kept in ${join(data, "old-stored-files")}`,
  ]);
  expect([leftover(data, "legacy/conflicts/history/x"), leftover(data, "ada/notes.jsonl"), leftover(data, "ada/kept.json"), leftover(data, "shore/an-old-migration")]).toEqual(['{"row":1}', "one\ntwo\n", "already there", undefined]);
  expect(migrations(data)).toContain("shore/an-old-migration");
  expect(tables(data)).toEqual([]);
  expect(logged(() => initializeDatabase(data))).toEqual([]);
});

test("while anything in the imitated filesystem can't be moved, a start keeps it all for a later one", () => {
  const data = install();
  legacyRow(data, "sdk_retired/eA", "{not json", "ada");
  legacyRow(data, "ada/notes.json", "untouched", "ada");

  const said = logged(() => initializeDatabase(data));

  expect(said.filter((line) => line.includes("used to imitate"))).toEqual([]);
  expect(legacyPaths(data)).toEqual(["ada/notes.json", "sdk_retired/eA"]);
  expect(leftover(data, "ada/notes.json")).toBeUndefined();
});

test("a start that can't keep what nothing reads leaves the imitated filesystem in place and says so", () => {
  const data = install();
  legacyRow(data, "ada/notes.json", "untouched", "ada");
  writeFileSync(join(data, "old-stored-files"), "not a folder");

  const said = logged(() => initializeDatabase(data));

  expect(said).toHaveLength(1);
  expect(said[0]).toStartWith(`shore: could not remove the filesystem ${databasePath(data)} used to imitate, so it is kept until a later start succeeds: `);
  expect(legacyPaths(data)).toEqual(["ada/notes.json"]);
});
