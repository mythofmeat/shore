import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { initializeDatabase } from "../src/storage/database.ts";
import { deleteDocument, readDocument, writeDocument } from "../src/storage/documents.ts";
import { databasePath, readState, writeState } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { testTmp } from "./support/tmp.ts";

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

test("starting moves the files Shore keeps for itself out of the database into the data directory, keeps a file already there, leaves the rest, and says so once", () => {
  const data = folder();
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const moved: Record<string, string> = {
    "halt.json": '{"since":"2026-12-04T00:00:00.000Z"}',
    "presence.json": '{"statuses":[]}',
    "last_seen.json": '{"at":"2026-12-04T00:00:00.000Z"}',
    "web_preferences.json": '{"shore.theme":"dark"}',
    "texts_seen.json": '{"wake":"Wake up."}',
    "matrix/rooms.json": '{"bindings":[]}',
    "matrix/events.json.corrupt.2026-08-08T01-02-03-456Z": "{not json",
  };
  for (const [path, content] of Object.entries(moved)) writeState(data, path, content);
  writeState(data, "matrix/prefs.json", '{"stale":true}');
  mkdirSync(join(data, "matrix"), { recursive: true });
  writeFileSync(join(data, "matrix", "prefs.json"), '{"newer":true}');
  const kept = ["ada/halt.json", "shore/images-out-of-database", "claude_agent_sessions.json"];
  for (const path of kept) writeState(data, path, "untouched", path.startsWith("ada/") ? "ada" : "");
  writeState(data, "ada/matrix/rooms.json", "a character's own", "ada");

  const said = spyOn(console, "info").mockImplementation(() => {});
  try {
    initializeDatabase(data);
    initializeDatabase(data);
    writeState(data, "halt.json", '{"since":"2026-12-05T00:00:00.000Z"}');
    initializeDatabase(data);
    expect(said.mock.calls.map((call) => String(call[0]))).toEqual([
      `shore: moved 8 files Shore keeps for itself out of ${databasePath(data)} into ${data}`,
      `shore: moved 1 files Shore keeps for itself out of ${databasePath(data)} into ${data}`,
    ]);
  } finally {
    said.mockRestore();
  }

  expect(Object.keys(moved).map((path) => readDocument(join(data, path)))).toEqual(Object.values(moved));
  expect(readDocument(join(data, "matrix", "prefs.json"))).toBe('{"newer":true}');
  expect([...Object.keys(moved), "matrix/prefs.json"].map((path) => readState(data, path))).toEqual([...Object.keys(moved), "matrix/prefs.json"].map(() => undefined));
  expect([...kept, "ada/matrix/rooms.json"].map((path) => readState(data, path))).toEqual(["untouched", "untouched", "untouched", "a character's own"]);
  expect(existsSync(join(data, "ada"))).toBe(false);
  expect(existsSync(join(data, "shore"))).toBe(false);
});
