import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { autoVacuumMode, initializeDatabase, OutdatedDatabaseError, useIncrementalVacuum } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath, withStorage } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";
import { legacyRow, readLegacyRow } from "./support/legacy_state.ts";

function olderDatabase(): string {
  const dir = testTmp(`database-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "shore.db");
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL; CREATE TABLE rows (data BLOB)");
  for (let i = 0; i < 40; i++) db.run("INSERT INTO rows VALUES (?1)", [crypto.getRandomValues(new Uint8Array(50_000))]);
  db.run("DELETE FROM rows");
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return path;
}

function vacuumMode(path: string): number {
  const db = new Database(path, { readonly: true });
  try {
    return autoVacuumMode(db);
  } finally {
    db.close();
  }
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

test("a database an older version left is rewritten once so deleted rows give their space back, saying how long it took and what it saved", () => {
  const path = olderDatabase();
  const before = statSync(path).size;
  const reader = new Database(path);
  const clock = spyOn(performance, "now");
  clock.mockReturnValueOnce(1000).mockReturnValue(3250);
  let said: string[];
  try {
    said = logged(() => useIncrementalVacuum(path));
  } finally {
    clock.mockRestore();
    reader.close();
  }
  const after = statSync(path).size;

  expect(after).toBeLessThan(before / 10);
  expect(vacuumMode(path)).toBe(2);
  expect(said).toEqual([
    `shore: rewriting ${path} (${(before / 1_048_576).toFixed(1)} MB) once so that deleted rows give space back to the filesystem`,
    `shore: rewrote ${path} in 2.3 s: ${(before / 1_048_576).toFixed(1)} MB -> ${(after / 1_048_576).toFixed(1)} MB`,
  ]);
  expect(logged(() => useIncrementalVacuum(path))).toEqual([]);
});

test("waits for another process holding the database locked before rewriting it, and closes its connection after", async () => {
  const path = olderDatabase();
  const locked = `${path}.locked`;
  const writer = Bun.spawn([process.execPath, "-e", [
    `const { Database } = require("bun:sqlite");`,
    `const db = new Database(${JSON.stringify(path)});`,
    `db.run("BEGIN EXCLUSIVE");`,
    `db.run("INSERT INTO rows VALUES (zeroblob(10))");`,
    `require("node:fs").writeFileSync(${JSON.stringify(locked)}, "");`,
    `setTimeout(() => { db.run("COMMIT"); db.close(); }, 300);`,
  ].join("\n")]);
  await until(() => existsSync(locked), "the other process took its lock");

  const said = logged(() => useIncrementalVacuum(path));

  await writer.exited;
  expect(said.filter((line) => line.includes("could not rewrite"))).toEqual([]);
  expect(existsSync(`${path}-wal`)).toBe(false);
  expect(vacuumMode(path)).toBe(2);
});

test("starting drops the tables that imports from older releases left behind, keeps everything else, and gives back the space deleted rows took", () => {
  const data = testTmp(`database-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const path = databasePath(data);
  const old = new Database(path);
  try {
    old.run("CREATE TABLE storage_imports (source TEXT PRIMARY KEY, digest TEXT NOT NULL)");
    old.run("CREATE TABLE storage_import_rows (kind TEXT, table_name TEXT, digest BLOB, occurrence INTEGER, target_id INTEGER)");
    old.run("CREATE TABLE history_metadata (key TEXT PRIMARY KEY, value INTEGER)");
    old.run("INSERT INTO storage_imports VALUES ('/old/history.db', 'abc')");
    for (let i = 0; i < 40; i++) {
      old.run("INSERT INTO storage_import_rows VALUES ('history', 'history_messages', ?1, ?2, ?2)", [crypto.getRandomValues(new Uint8Array(50_000)), i]);
    }
    old.run("INSERT INTO history_metadata VALUES ('display_version', 3)");
  } finally {
    old.close();
  }

  initializeDatabase(data);

  const after = new Database(path, { readonly: true });
  try {
    const tables = (after.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
    expect(tables.filter((name) => ["storage_imports", "storage_import_rows", "history_metadata"].includes(name))).toEqual([]);
    expect(["migrations", "history_messages", "calls"].filter((name) => !tables.includes(name))).toEqual([]);
    expect((after.query("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count).toBe(0);
  } finally {
    after.close();
  }
});

function convertedDatabase(): string {
  const data = testTmp(`database-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  return data;
}

test("a start refuses a database an older release hasn't finished converting, names each thing left and the release that converts it, and leaves those things as they were", () => {
  const data = convertedDatabase();
  legacyRow(data, "ada/notes.json", "{}", "ada");
  withStorage(data, (db) => {
    db.run("CREATE TABLE capture_requests (id INTEGER PRIMARY KEY)");
    db.run("DELETE FROM migrations WHERE name IN ('shore/images-out-of-database', 'shore/thread-files-became-pins')");
  });
  mkdirSync(join(data, "media", "ada", "attachments"), { recursive: true });
  mkdirSync(join(data, "media", "bea", "blobs"), { recursive: true });
  mkdirSync(join(data, "media", "bea", "pictures"), { recursive: true });
  closeStorageConnections();

  let refused: unknown;
  try { initializeDatabase(data); } catch (error) { refused = error; }

  expect(handlesUnder(data), "the connection it checked with is closed").toBe(0);

  expect(refused).toBeInstanceOf(OutdatedDatabaseError);
  expect((refused as OutdatedDatabaseError).message).toBe(
    `${databasePath(data)} holds data from before Shore 4.77 that this version no longer converts: ` +
      "files kept in the database's imitation of a filesystem; captured API traffic; image data inside the database; thread files that aren't pins yet; " +
      `pictures in ${join(data, "media", "ada", "attachments")}; pictures in ${join(data, "media", "bea", "blobs")}. ` +
      "Start Shore 4.77.1 on these folders once so it brings them up to date, then start this version again.",
  );
  expect(readLegacyRow(data, "ada/notes.json")).toBe("{}");
  expect(withStorage(data, (db) => db.query("SELECT name FROM migrations WHERE name GLOB 'shore/*' ORDER BY name").all())).toHaveLength(4);
  expect(existsSync(join(data, "media", "ada", "attachments"))).toBe(true);
});

test("each conversion an older release left unfinished is enough on its own to refuse the start", () => {
  const names = [
    "shore/archived-pictures-by-root-with-workspace",
    "shore/claude-agent-calls-from-before-its-subscription-default",
    "shore/images-out-of-database",
    "shore/thread-files-became-pins",
    "shore/wake-calls-from-when-they-were-recorded-as-heartbeats",
    "shore/wake-events-and-transcripts-from-when-they-were-filed-under-heartbeat",
  ];
  for (const name of names) {
    const data = convertedDatabase();
    withStorage(data, (db) => db.query("DELETE FROM migrations WHERE name = ?1").run(name));
    expect(() => { initializeDatabase(data); }, name).toThrow(OutdatedDatabaseError);
  }
  for (const dir of ["attachments", "tools", "blobs"]) {
    const data = convertedDatabase();
    mkdirSync(join(data, "media", "ada", dir), { recursive: true });
    expect(() => { initializeDatabase(data); }, dir).toThrow(`pictures in ${join(data, "media", "ada", dir)}`);
  }
});

test("a database that is up to date starts again and again, and one with the imitated filesystem but no record of migrations is still refused", () => {
  const data = convertedDatabase();
  initializeDatabase(data);
  initializeDatabase(data);
  const bare = testTmp(`database-${crypto.randomUUID()}`);
  mkdirSync(bare, { recursive: true });
  const old = new Database(databasePath(bare));
  old.run("CREATE TABLE state_files (path TEXT PRIMARY KEY, character TEXT NOT NULL, content BLOB NOT NULL)");
  old.close();
  expect(() => { initializeDatabase(bare); }).toThrow("files kept in the database's imitation of a filesystem");
});
