import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { CallStore, ZERO_USAGE } from "../src/call_store.ts";
import { testTmp } from "./support/tmp.ts";
import { oldTranscript } from "./support/old_transcripts.ts";

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 9, 12, minute));
const MARK = randomBytes(30_000).toString("hex");

function held(path: string, needle: Uint8Array): boolean {
  return [path, `${path}-wal`].some((file) => existsSync(file) && readFileSync(file).includes(needle));
}

function blobs(store: CallStore): Map<string, Uint8Array> {
  return new Map((store.database.query("SELECT hash, data FROM capture_blobs").all() as { hash: string; data: Uint8Array }[]).map((row) => [row.hash, row.data]));
}

test("purging a turn's captures takes its calls, their exchanges and transcripts, and every call from then on in its thread or with no thread, wipes what they held, and leaves the rest, while a dry run only counts them", async () => {
  const path = join(await mkdtemp(testTmp("shore-capture-purge-")), "captures.db");
  const store = CallStore.open(path);
  const call = (call_id: string, minute: number, thread: string | null, turn: string | null, character = "ada", body = `{"call":"${call_id}"}`): void => {
    store.recordCall({ call_id, ts: at(minute), character, call_type: "message", thread, turn, usage: ZERO_USAGE, request_body: body });
    store.recordHttpCall({ call_id, seq: 0, ts: at(minute), character, method: "POST", url: "https://api.example/v1", status: 200, request_headers: [], request_body: new TextEncoder().encode(`${call_id}-wire`), response_headers: [], response_body: null });
  };
  call("before", 0, "main", "at_1");
  call("own", 1, "main", "at_2", "ada", JSON.stringify({ secret: MARK }));
  call("later", 6, "main", null);
  call("garden", 7, "garden", "at_9");
  call("loose", 8, null, null);
  call("early", 0, null, null);
  call("other", 7, "main", "at_2", "bo");
  oldTranscript(store, { ts: at(1), source: "wake", character: "ada", thread: "main", turn: "at_2", iteration: 0, entry_json: "{}" });
  oldTranscript(store, { ts: at(0), source: "wake", character: "ada", thread: "main", turn: "at_1", iteration: 0, entry_json: "{}" });
  const before = blobs(store);
  const ids = (table: string): string[] => (store.database.query(`SELECT call_id FROM ${table} ORDER BY id`).all() as { call_id: string }[]).map((row) => row.call_id);
  const all = [ids("capture_calls"), ids("capture_http_calls")];
  const scopes = [{ character: "ada", thread: "main", turns: ["at_2"], since: at(5) }, { character: "ada", thread: null, turns: [], since: at(5) }];
  const unwritten = statSync(`${path}-wal`).size;
  expect([store.purgeTurns(scopes, true), ids("capture_calls"), ids("capture_http_calls"), blobs(store).size, unwritten > 0, statSync(`${path}-wal`).size]).toEqual([7, ...all, before.size, true, unwritten]);
  expect(store.purgeTurns(scopes)).toBe(7);
  expect([ids("capture_calls"), ids("capture_http_calls"), store.database.query("SELECT turn FROM capture_transcripts").values().flat()]).toEqual([
    ["before", "garden", "early", "other"], ["before", "garden", "early", "other"], ["at_1"],
  ]);
  const after = blobs(store);
  const gone = [...before].filter(([hash]) => !after.has(hash)).map(([, data]) => data);
  expect([gone.reduce((sum, data) => sum + data.length, 0) > 30_000, gone.filter((data) => held(path, data)).length, statSync(`${path}-wal`).size, store.database.query("PRAGMA secure_delete").get()]).toEqual([true, 0, 0, { secure_delete: 2 }]);
  expect(store.purgeTurns([{ character: "ada", thread: "main", turns: [], since: at(30) }])).toBe(0);
  store.close();
});

test("a store from before turns were recorded gains the columns and keeps its calls", async () => {
  const path = join(await mkdtemp(testTmp("shore-capture-purge-")), "captures.db");
  const { Database } = await import("bun:sqlite");
  const old = new Database(path, { create: true });
  old.run("CREATE TABLE capture_calls (id INTEGER PRIMARY KEY, call_id TEXT, ts TEXT, ts_unix INTEGER, call_type TEXT, character TEXT, model TEXT, provider TEXT, sdk TEXT, rid TEXT, finish_reason TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, duration_ms INTEGER, error TEXT, request_payload_id INTEGER, response_payload_id INTEGER)");
  old.run("CREATE TABLE capture_transcripts (id INTEGER PRIMARY KEY, ts TEXT, ts_unix INTEGER, source TEXT, character TEXT, call_type TEXT, iteration INTEGER, model TEXT, provider TEXT, finish_reason TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, entry_zstd BLOB NOT NULL)");
  old.run("INSERT INTO capture_calls (call_id, ts, ts_unix, character) VALUES ('kept', '2026-12-09T12:00:00Z', 1, 'ada')");
  old.close();
  const store = CallStore.open(path);
  const columns = (table: string): string[] => (store.database.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name).slice(-2);
  expect([columns("capture_calls"), columns("capture_transcripts"), store.database.query("SELECT call_id, thread, turn FROM capture_calls").all()]).toEqual([["thread", "turn"], ["thread", "turn"], [{ call_id: "kept", thread: null, turn: null }]]);
  const indexes = (store.database.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%_thread' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
  expect(indexes).toEqual(["idx_capture_calls_thread", "idx_capture_transcripts_thread"]);
  store.close();
  CallStore.open(path).close();
});
