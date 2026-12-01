import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { historyIndexSection } from "../src/commands/history_index.ts";
import type { HistoryIndexProgress } from "../src/memory/history_index_service.ts";
import { handlesUnder } from "./support/handles.ts";
import { testTmp } from "./support/tmp.ts";

async function place(): Promise<string> {
  const dir = testTmp(`history-index-section-${crypto.randomUUID()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

function progress(indexPath: string, extra: Partial<HistoryIndexProgress> = {}): HistoryIndexProgress {
  return { character: "frank", conversationDir: "", dbPath: "", indexPath, failures: 0, retryAt: 0, lastError: undefined, ...extra };
}

function indexWith(path: string, metadata: Record<string, string>): void {
  const db = new Database(path);
  db.run("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT)");
  for (const [key, value] of Object.entries(metadata)) db.query("INSERT INTO metadata (key, value) VALUES (?1, ?2)").run(key, value);
  db.close();
}

test("there is no section without an index service or a character it indexes", () => {
  expect(historyIndexSection(undefined, "frank")).toBeNull();
  expect(historyIndexSection({ progressFor: () => undefined }, "frank")).toBeNull();
});

test("an index not built yet, or not counted yet, holds no messages, and one that is counted says how many, leaving the index closed", async () => {
  const dir = await place();
  const path = join(dir, "chat_logs.db");
  expect(historyIndexSection({ progressFor: () => progress(path), now: () => 0 }, "frank")).toStrictEqual({ path, messages: 0, background: { failures: 0 } });
  indexWith(path, {});
  expect(historyIndexSection({ progressFor: () => progress(path), now: () => 0 }, "frank")).toMatchObject({ messages: 0 });
  const counted = join(dir, "counted.db");
  indexWith(counted, { messages: "7" });
  expect(historyIndexSection({ progressFor: () => progress(counted), now: () => 0 }, "frank")).toMatchObject({ messages: 7 });
  expect(handlesUnder(dir)).toBe(0);
});

test("an index that can't be read says why", async () => {
  const dir = await place();
  const path = join(dir, "chat_logs.db");
  await writeFile(path, "not a database at all, just words that go on long enough to fill a header");
  expect(historyIndexSection({ progressFor: () => progress(path) }, "frank")).toEqual({ error: "file is not a database" });
});

test("a rebuild that failed shows its failures, its last error, and how many seconds until it is tried again", async () => {
  const dir = await place();
  const failing = progress(join(dir, "chat_logs.db"), { failures: 2, lastError: "disk full", retryAt: 20_005 });
  expect(historyIndexSection({ progressFor: () => failing, now: () => 10_000 }, "frank")).toMatchObject({ background: { failures: 2, last_error: "disk full", retry_in_secs: 11 } });
  expect(historyIndexSection({ progressFor: () => failing, now: () => 20_005 }, "frank")).toMatchObject({ background: { failures: 2, last_error: "disk full" } });
  expect(Object.keys((historyIndexSection({ progressFor: () => failing, now: () => 20_005 }, "frank") as { background: object }).background)).toEqual(["failures", "last_error"]);
});
