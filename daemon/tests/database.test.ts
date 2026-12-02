import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { autoVacuumMode, useIncrementalVacuum } from "../src/storage/database.ts";
import { testTmp } from "./support/tmp.ts";
import { until } from "./support/until.ts";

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
