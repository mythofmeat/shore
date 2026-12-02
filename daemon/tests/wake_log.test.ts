import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { decodeEvent, WakeLog } from "../src/autonomy/wake_log.ts";
import { shoreLog } from "../src/log.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { closeStorageConnections, databasePath, insertEvent, withStorage } from "../src/storage/store.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const WHEN = "2026-11-01T00:00:00.000Z";

test("a wake log whose stored events can't be read says so and answers with the newest hundred it still holds", async () => {
  const data = join(await mkdtemp(testTmp("shore-wake-log-")), "data");
  initializeDatabase(data);
  const log = await WakeLog.load(join(data, "ada", "wakes.jsonl"));
  for (let n = 1; n <= 101; n += 1) log.push("message_sent", `event ${String(n)}`, WHEN);
  expect(log.recent(200).map((event) => event.detail)).toEqual(Array.from({ length: 101 }, (_, index) => `event ${String(index + 1)}`));

  closeStorageConnections();
  const db = new Database(databasePath(data));
  db.run("ALTER TABLE events RENAME COLUMN content TO content_elsewhere");
  db.close();
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect(log.recent(200).map((event) => event.detail)).toEqual(Array.from({ length: 100 }, (_, index) => `event ${String(index + 2)}`));
    expect(said.mock.calls.map((call) => String(call[0]).split(":").slice(0, 2).join(":"))).toEqual(["shore: failed to read retained wake events"]);
  } finally {
    said.mockRestore();
  }
});

async function freshLog(stored: readonly string[] = []): Promise<{ data: string; path: string; log: WakeLog }> {
  const data = join(await mkdtemp(testTmp("shore-wake-log-")), "data");
  initializeDatabase(data);
  withStorage(data, (db) => {
    for (const content of stored) insertEvent(db, { character: "ada", kind: "wake", timestamp: WHEN, content });
  });
  const path = join(data, "ada", "wakes.jsonl");
  return { data, path, log: await WakeLog.load(path) };
}

function breakStorage(data: string): () => void {
  closeStorageConnections();
  for (const suffix of ["-wal", "-shm"]) rmSync(databasePath(data) + suffix, { force: true });
  writeFileSync(databasePath(data), "not a database");
  return () => {
    closeStorageConnections();
    rmSync(databasePath(data), { force: true });
  };
}

const event = (detail: string, kind = "wake"): string => JSON.stringify({ timestamp: WHEN, kind, detail });

test("a stored line is read as a wake event only when it is one", () => {
  expect(decodeEvent(event("woke"))).toEqual({ timestamp: WHEN, kind: "wake", detail: "woke" });
  for (const line of ["{", "null", "5", '"text"', JSON.stringify({ timestamp: WHEN, kind: "wake" }), JSON.stringify({ kind: "wake", detail: "d" }), event("d", "heartbeat"), JSON.stringify({ timestamp: WHEN, kind: 5, detail: "d" })]) {
    expect(decodeEvent(line), line).toBeUndefined();
  }
});

test("a wake log answers from the events it loaded while it holds enough, even when a newer stored line can't be read", async () => {
  const { log } = await freshLog([event("first"), event("second"), event("lost", "heartbeat")]);
  expect(log.recent(2).map((each) => each.detail)).toEqual(["first", "second"]);
  expect(log.recent(3).map((each) => each.detail)).toEqual(["first", "second"]);
});

test("events Shore couldn't store are stored with the next flush, each once, and a flush with nothing new leaves the store alone", async () => {
  const { data, path, log } = await freshLog();
  log.push("wake", "first", WHEN);
  const repair = breakStorage(data);
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    await log.flushIfDirty();
    expect(said.mock.calls.map((call) => String(call[0]).split(":").slice(0, 2).join(":"))).toEqual([`shore: failed to flush the wake log at ${path}`]);
    repair();
    await log.flushIfDirty();
    log.push("wake", "second", WHEN);
    await log.flushIfDirty();
    expect((await WakeLog.load(path)).recent(10).map((each) => each.detail)).toEqual(["first", "second"]);

    breakStorage(data);
    await log.flushIfDirty();
    expect(said).toHaveBeenCalledTimes(1);
  } finally {
    said.mockRestore();
  }
});
