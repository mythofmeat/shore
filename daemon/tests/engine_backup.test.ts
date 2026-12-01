import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";

import { backupBeforeWrite, backupDirFor, resetBackupThrottle } from "../src/engine/backup.ts";
import { initializeDatabase } from "../src/storage/database.ts";
import { atPath, durablePath, listDurableFiles, threadFile, writeDurable } from "../src/storage/files.ts";
import { testTmp } from "./support/tmp.ts";

const T = Date.parse("2026-11-24T12:00:00.000Z");

test("a conversation is backed up before a write at most once in ten seconds unless the throttle is reset, and keeps its newest eight backups", async () => {
  const data = testTmp(`engine-backup-${crypto.randomUUID()}`);
  mkdirSync(data, { recursive: true });
  initializeDatabase(data);
  const file = threadFile(data, "ada", "main", "active.jsonl");
  writeDurable(file, "a line\n");
  const backedUp = async (at: number): Promise<boolean> => await backupBeforeWrite(file, () => at) !== undefined;

  expect([await backedUp(T), await backedUp(T + 9_999), await backedUp(T + 10_000), await backedUp(T + 10_001)]).toEqual([true, false, true, false]);
  resetBackupThrottle();
  expect(await backedUp(T + 10_002)).toBe(true);

  for (let step = 1; step <= 8; step += 1) await backedUp(T + step * 60_000);
  const backups = listDurableFiles(atPath(file, backupDirFor(durablePath(file))));
  expect(backups).toHaveLength(8);
  expect(backups.toSorted().at(0)).toBe(`active.jsonl.${new Date(T + 60_000).toISOString().replace(/[:.]/g, "-")}`);
});
