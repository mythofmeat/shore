import { Database } from "bun:sqlite";
import { statSync } from "node:fs";

import { HistoryStore } from "../engine/history_store.ts";
import { Ledger } from "../ledger/store.ts";
import { shoreLog } from "../log.ts";
import { megabytes, secondsSince } from "./log_units.ts";
import { unfinishedMigrations } from "./migrations.ts";
import { databasePath, openStorage, withStorage } from "./store.ts";

export class OutdatedDatabaseError extends Error {
  constructor(readonly path: string, readonly unfinished: readonly string[]) {
    super(`${path} holds data from before Shore 4.77 that this version no longer converts: ${unfinished.join("; ")}. Start Shore 4.77.1 on these folders once so it brings them up to date, then start this version again.`);
  }
}

const INCREMENTAL = 2;

export function initializeDatabase(data: string): void {
  const path = databasePath(data);
  const fresh = openStorage(data);
  let unfinished: string[];
  try { unfinished = unfinishedMigrations(fresh, data); } finally { fresh.close(); }
  if (unfinished.length > 0) throw new OutdatedDatabaseError(path, unfinished);
  Ledger.create(path).close();
  HistoryStore.open(path).close();
  useIncrementalVacuum(path);
  withStorage(data, (db) => db.run("PRAGMA incremental_vacuum;"));
}

export function autoVacuumMode(db: Database): number {
  return (db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum;
}

export function useIncrementalVacuum(path: string): void {
  const db = new Database(path, { readwrite: true });
  try {
    db.run("PRAGMA busy_timeout = 5000;");
    if (autoVacuumMode(db) === INCREMENTAL) return;
    const before = statSync(path).size;
    shoreLog.info(`shore: rewriting ${path} (${megabytes(before)} MB) once so that deleted rows give space back to the filesystem`);
    const started = performance.now();
    db.run("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
    db.run("PRAGMA wal_checkpoint(TRUNCATE);");
    shoreLog.info(`shore: rewrote ${path} in ${secondsSince(started)} s: ${megabytes(before)} MB -> ${megabytes(statSync(path).size)} MB`);
  } catch (error) {
    shoreLog.warn(`shore: could not rewrite ${path}, so deleted rows will not give their space back until a later start succeeds: ${String(error)}`);
  } finally {
    db.close();
  }
}
