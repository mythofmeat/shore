import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { relative } from "node:path";

import { appendDurableLine, durableExists, fileScope, initializeDurableLines, readDurable, threadFile, updateDurableLine } from "../src/storage/files.ts";
import { closeStorageConnections, withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  closeStorageConnections();
});

function freshData(): string {
  const data = testTmp(`files-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  return data;
}

test("a stored file belongs to the character above the last threads folder that holds a thread file, or above its backups, whatever the thread is called", () => {
  expect([
    fileScope("/d/ada/threads/backups/active.jsonl"),
    fileScope("/d/ada/threads/main/backups/threads/a/b"),
    fileScope("/home/u/threads/data/ada/threads/main/compaction-checkpoint.json"),
    fileScope("/d/ada/notes.json"),
    fileScope("/d/ada/backups/2026/notes.json"),
  ]).toEqual([
    { data: "/d", key: "ada/threads/backups/active.jsonl", character: "ada" },
    { data: "/d", key: "ada/threads/main/backups/threads/a/b", character: "ada" },
    { data: "/home/u/threads/data", key: "ada/threads/main/compaction-checkpoint.json", character: "ada" },
    { data: "/d", key: "ada/notes.json", character: "ada" },
    { data: "/d", key: "ada/backups/2026/notes.json", character: "ada" },
  ]);
});

test("a threads folder only counts when a folder holds it, so a relative path that starts with one does not", () => {
  expect(fileScope("threads/main/active.jsonl")).toEqual({ data: "threads", key: "main/active.jsonl", character: "main" });
  expect(fileScope("/threads/backups/active.jsonl")).toEqual({ data: ".", key: relative(".", "/threads/backups/active.jsonl"), character: "" });
});

test("a stored file that can't be read is not taken for a missing one", () => {
  const data = freshData();
  const file = threadFile(data, "ada", "main", "active.jsonl");
  expect(durableExists(file)).toBe(false);
  withStorage(data, (db) => db.query("INSERT INTO state_files(path, character, content) VALUES (?1, 'ada', ?2)").run(file.key, new Uint8Array([1, 2, 3])));
  expect(() => durableExists(file)).toThrow();
});

test("setting up a conversation's lines keeps the ones already stored unless asked to repair them", () => {
  const data = freshData();
  const file = threadFile(data, "ada", "main", "active.jsonl");
  appendDurableLine(file, "kept\n");

  initializeDurableLines(file, () => "replacement\n");
  expect(readDurable(file)).toBe("kept\n");

  initializeDurableLines(file, () => "repaired\n", true);
  expect(readDurable(file)).toBe("repaired\n");
});

test("updating a line that isn't there fails, naming the line", () => {
  const data = freshData();
  const file = threadFile(data, "ada", "main", "active.jsonl");
  appendDurableLine(file, "only\n");

  updateDurableLine(file, 0, "changed\n");
  expect(readDurable(file)).toBe("changed\n");
  expect(() => updateDurableLine(file, 1, "nowhere\n")).toThrow("Missing message row ada/threads/main/active.jsonl:1");
});
