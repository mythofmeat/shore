import { shoreLog } from "../src/log.ts";
import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { initializeDatabase } from "../src/storage/database.ts";
import { deleteDocument, readDocument, writeDocument } from "../src/storage/documents.ts";
import { databasePath, withStorage } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { readPromptSnapshotFile } from "./support/storage.ts";
import { testTmp } from "./support/tmp.ts";
import { leftover, legacyRow, readLegacyRow } from "./support/legacy_state.ts";

function folder(): string {
  return testTmp(`documents-${crypto.randomUUID()}`);
}

test("a document reads as missing until written, then reads back whole, private to its user, with nothing half-written beside it or left open, and deleting it twice is fine", () => {
  const root = folder();
  const path = join(root, "a", "b", "kept.json");
  expect(readDocument(path)).toBeUndefined();

  writeDocument(path, '{"first":true}');
  writeDocument(path, '{"second":true}');

  expect(readDocument(path)).toBe('{"second":true}');
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readdirSync(join(root, "a", "b"))).toEqual(["kept.json"]);
  expect(handlesUnder(root)).toBe(0);

  deleteDocument(path);
  deleteDocument(path);
  expect(readDocument(path)).toBeUndefined();
});

test("a document that is there but can't be read is an error, not a missing document", () => {
  const path = join(folder(), "kept.json");
  mkdirSync(path, { recursive: true });
  expect(() => readDocument(path)).toThrow(/EISDIR/);
});

test("starting moves the files Shore keeps for itself and for each character out of the database into the data directory, keeps a file already there, leaves the rest, and says so once", () => {
  const data = folder();
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const moved: [string, string, string][] = [
    ["halt.json", '{"since":"2026-12-04T00:00:00.000Z"}', ""],
    ["presence.json", '{"statuses":[]}', ""],
    ["last_seen.json", '{"at":"2026-12-04T00:00:00.000Z"}', ""],
    ["web_preferences.json", '{"shore.theme":"dark"}', ""],
    ["texts_seen.json", '{"wake":"Wake up."}', ""],
    ["matrix/rooms.json", '{"bindings":[]}', ""],
    ["matrix/events.json.corrupt.2026-08-08T01-02-03-456Z", "{not json", ""],
    ["ada/threads.json", '{"version":1}', "ada"],
    ["ada/diary.json", '{"entries":["a day"]}', "ada"],
    ["ada/threads/main/wake.json", '{"through":1}', "ada"],
    ["ada/threads/side/later", "2026-12-04T00:00:00.000Z\n", "ada"],
  ];
  for (const [path, content, character] of moved) legacyRow(data, path, content, character);
  legacyRow(data, "matrix/prefs.json", '{"stale":true}');
  mkdirSync(join(data, "matrix"), { recursive: true });
  writeFileSync(join(data, "matrix", "prefs.json"), '{"newer":true}');
  const kept: [string, string][] = [
    ["ada/halt.json", "ada"],
    ["bea/threads.json", "ada"],
    ["cat/threads.json", ""],
    ["shore/images-out-of-database", ""],
    ["claude_agent_sessions.json", ""],
  ];
  for (const [path, character] of kept) legacyRow(data, path, "untouched", character);
  const snapshots = ["ada/threads/side/active_prompt/later", "ada/threads/side/active_prompt/thread_pins/threads.json"];
  for (const path of snapshots) legacyRow(data, path, "a snapshot", "ada");

  const said = spyOn(shoreLog, "info").mockImplementation(() => {});
  try {
    initializeDatabase(data);
    initializeDatabase(data);
    legacyRow(data, "halt.json", '{"since":"2026-12-05T00:00:00.000Z"}');
    initializeDatabase(data);
    const retired = `shore: removed the filesystem ${databasePath(data)} used to imitate, now that what it held has a place of its own`;
    expect(said.mock.calls.map((call) => String(call[0]))).toEqual([
      `shore: moved 12 files Shore keeps for itself out of ${databasePath(data)} into ${data}`,
      `shore: moved 2 prompt snapshot files and edit queues in ${databasePath(data)} into tables of their own`,
      `${retired}; 4 files nothing reads any more were kept in ${join(data, "old-stored-files")}`,
      `shore: moved 1 files Shore keeps for itself out of ${databasePath(data)} into ${data}`,
      retired,
    ]);
  } finally {
    said.mockRestore();
  }

  expect(moved.map(([path]) => readDocument(join(data, path)))).toEqual(moved.map(([, content]) => content));
  expect(readDocument(join(data, "matrix", "prefs.json"))).toBe('{"newer":true}');
  const gone = [...moved.map(([path]) => path), "matrix/prefs.json"];
  expect(gone.map((path) => readLegacyRow(data, path))).toEqual(gone.map(() => undefined));
  const files = kept.filter(([path]) => !path.startsWith("shore/"));
  expect(files.map(([path]) => leftover(data, path))).toEqual(files.map(() => "untouched"));
  expect(withStorage(data, (db) => db.query("SELECT name FROM migrations WHERE name = 'shore/images-out-of-database'").all())).toEqual([{ name: "shore/images-out-of-database" }]);
  expect(kept.filter(([path]) => existsSync(join(data, path)))).toEqual([]);
  expect(snapshots.filter((path) => existsSync(join(data, path)))).toEqual([]);
  expect([readPromptSnapshotFile(join(data, "ada"), "later", "side"), readPromptSnapshotFile(join(data, "ada"), "thread_pins/threads.json", "side")]).toEqual(["a snapshot", "a snapshot"]);
});
