import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { mkdirSync, statSync } from "node:fs";

import { CallStore, ZERO_USAGE } from "../src/call_store.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath } from "../src/storage/store.ts";
import { handlesUnder } from "./support/handles.ts";
import { testTmp } from "./support/tmp.ts";
import { leftover, legacyRow } from "./support/legacy_state.ts";
import { join } from "node:path";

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

function tables(path: string): unknown[] {
  const db = new Database(path, { readonly: true });
  try {
    return db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'capture_*'").values().flat();
  } finally {
    db.close();
  }
}

test("starting takes captured traffic out of the database once, gives the space back, says so, keeps everything else and leaves nothing open", () => {
  const data = testTmp(`captures-db-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const path = databasePath(data);
  const old = CallStore.open(path);
  for (let i = 0; i < 40; i++) {
    old.recordCall({ call_id: `call-${String(i)}`, ts: new Date("2026-11-01T00:00:00Z"), character: "ada", usage: ZERO_USAGE, request_body: Buffer.from(crypto.getRandomValues(new Uint8Array(50_000))).toString("base64") });
  }
  old.close();
  legacyRow(data, "ada/notes.json", "kept", "ada");
  closeStorageConnections();
  const settled = new Database(path);
  settled.run("PRAGMA wal_checkpoint(TRUNCATE)");
  settled.close();
  expect(tables(path)).toHaveLength(5);
  const before = statSync(path).size;

  const clock = spyOn(performance, "now");
  clock.mockReturnValueOnce(1000).mockReturnValue(3250);
  let said: string[];
  try {
    said = logged(() => initializeDatabase(data));
  } finally {
    clock.mockRestore();
  }
  const after = statSync(path).size;

  expect(after).toBeLessThan(before / 4);
  expect(said).toEqual([
    `shore: removed captured API traffic from ${path} in 2.3 s: ${(before / 1_048_576).toFixed(1)} MB -> ${(after / 1_048_576).toFixed(1)} MB; new captures are kept in the cache folder, and the ones already taken are gone`,
    `shore: removed the filesystem ${path} used to imitate, now that what it held has a place of its own; 1 files nothing reads any more were kept in ${join(data, "old-stored-files")}`,
  ]);
  expect(tables(path)).toEqual([]);
  expect(leftover(data, "ada/notes.json")).toBe("kept");
  expect(logged(() => initializeDatabase(data))).toEqual([]);
  closeStorageConnections();
  expect(handlesUnder(data)).toBe(0);
});
