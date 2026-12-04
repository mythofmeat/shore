import { Database } from "bun:sqlite";
import { statSync } from "node:fs";

import { HistoryStore } from "../engine/history_store.ts";
import { Ledger } from "../ledger/store.ts";
import { shoreLog } from "../log.ts";
import { moveAgentStateOutOfFiles } from "./agent_state_migration.ts";
import { moveCapturesOutOfDatabase } from "./captures_db_migration.ts";
import { moveConversationsOutOfFiles } from "./conversation_migration.ts";
import { movePromptSnapshotsOutOfFiles } from "./prompt_snapshot_migration.ts";
import { forgetConversationBackups } from "./conversation_backups.ts";
import { moveDocumentsOutOfDatabase } from "./documents_migration.ts";
import { adoptMigrationMarks, retireLegacyState } from "./legacy_state.ts";
import { megabytes, secondsSince } from "./log_units.ts";
import { databasePath, withStorage } from "./store.ts";
import { moveStoredThreadFilesToPins } from "./thread_pins_migration.ts";

const INCREMENTAL = 2;

export function initializeDatabase(data: string): void {
  const path = databasePath(data);
  moveCapturesOutOfDatabase(data);
  adoptMigrationMarks(data);
  Ledger.create(path).close();
  HistoryStore.open(path).close();
  useIncrementalVacuum(path);
  moveStoredThreadFilesToPins(data);
  forgetConversationBackups(data);
  const moved = [moveDocumentsOutOfDatabase, moveAgentStateOutOfFiles, movePromptSnapshotsOutOfFiles, moveConversationsOutOfFiles].map((move) => move(data));
  if (!moved.includes(false)) retireLegacyState(data);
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
