import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  closeStorageConnections,
  databasePath,
  insertEvent,
  openStorage,
  readEvents,
  withStorage,
} from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  closeStorageConnections();
});

function freshData(): string {
  const data = testTmp(`store-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  return data;
}

function isOpen(db: Database): boolean {
  try {
    db.query("SELECT 1").get();
    return true;
  } catch {
    return false;
  }
}

function connection(data: string): Database {
  return withStorage(data, (db) => db);
}

function replaceWith(data: string, content: Buffer): void {
  const next = join(data, "next.db");
  writeFileSync(next, content);
  renameSync(next, databasePath(data));
}

test("the database file is readable by its owner alone", () => {
  const data = freshData();
  openStorage(data).close();
  expect(statSync(databasePath(data)).mode & 0o777).toBe(0o600);
});

test("a file that isn't a database fails to open and leaves nothing open behind it", () => {
  const data = freshData();
  writeFileSync(databasePath(data), Buffer.alloc(4096, "x"));
  expect(() => openStorage(data)).toThrow("file is not a database");
  expect(handlesUnder(data)).toBe(0);
});

test("keeps 32 connections open at most, closing the one used longest ago", () => {
  const dirs = Array.from({ length: 33 }, () => freshData());
  const opened = dirs.slice(0, 32).map((data) => connection(data));
  expect(opened.every((db) => isOpen(db))).toBe(true);

  connection(dirs[0] ?? "");
  connection(dirs[32] ?? "");

  expect(opened.map((db) => isOpen(db))).toEqual([true, false, ...Array.from({ length: 30 }, () => true)]);
});

test("a database file replaced under an open connection is opened afresh, and the old connection is closed", () => {
  const data = freshData();
  withStorage(data, (db) => { insertEvent(db, { character: "ada", kind: "note", timestamp: "", content: "before" }); });
  const before = connection(data);
  before.run("PRAGMA wal_checkpoint(TRUNCATE)");
  const elsewhere = freshData();
  withStorage(elsewhere, (db) => { insertEvent(db, { character: "ada", kind: "note", timestamp: "", content: "after" }); });
  withStorage(elsewhere, (db) => db.run("PRAGMA wal_checkpoint(TRUNCATE)"));
  replaceWith(data, readFileSync(databasePath(elsewhere)));

  expect(readEvents(data, "ada", "note")).toEqual(["after"]);
  expect(isOpen(before)).toBe(false);
});

test("a replaced database that can't be opened gives up its place among the open connections", () => {
  const dirs = Array.from({ length: 32 }, () => freshData());
  const broken = freshData();
  const first = connection(dirs[0] ?? "");
  for (const data of dirs.slice(1, 31)) connection(data);
  connection(broken).run("PRAGMA wal_checkpoint(TRUNCATE)");
  replaceWith(broken, Buffer.alloc(4096, "x"));
  expect(() => connection(broken)).toThrow("file is not a database");

  connection(dirs[31] ?? "");

  expect(isOpen(first)).toBe(true);
});

test("events are read oldest first, the last few when a count is given, and only the ones named when ids are", () => {
  const data = freshData();
  withStorage(data, (db) => {
    for (const [key, content] of [["k1", "one"], ["k2", "two"], ["k3", "three"]] as const) insertEvent(db, { character: "ada", kind: "wake", key, timestamp: "", content });
  });

  expect(readEvents(data, "ada", "wake")).toEqual(["one", "two", "three"]);
  expect(readEvents(data, "ada", "wake", 1)).toEqual(["three"]);
  expect(readEvents(data, "ada", "wake", 0, ["k1", "k3"])).toEqual(["one", "three"]);
});
