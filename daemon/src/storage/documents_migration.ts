import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { writeDocument } from "./documents.ts";
import { hasLegacyState } from "./legacy_state.ts";
import { databasePath, unpack, withStorage } from "./store.ts";

const DOCUMENTS = ["halt.json", "presence.json", "last_seen.json", "web_preferences.json", "texts_seen.json", "matrix/*"];

const CHARACTER_DOCUMENTS = [
  "threads.json", "asked_wakes.json", "autonomy_state.json", "push.json", "sealed.json", "triggers.json",
  "diary.json", "dreams.json", "workspace_reads.json",
  "threads/*/wake.json", "threads/*/wake_replaced.json", "threads/*/read.json", "threads/*/later", "threads/*/context_tokens",
  "threads/*/reply_running.json", "threads/*/compaction-checkpoint.json", "threads/*/backups/*", "backups/*",
];

export function adoptDocuments(db: Database, data: string): number {
  if (!hasLegacyState(db)) return 0;
  const rows = db.query(`SELECT path, content FROM state_files
      WHERE EXISTS (SELECT 1 FROM json_each(?1) WHERE state_files.path GLOB json_each.value)
        OR (character <> '' AND substr(path, 1, length(character) + 1) = character || '/' AND path NOT GLOB '*/active_prompt/*'
          AND EXISTS (SELECT 1 FROM json_each(?2) WHERE substr(state_files.path, length(state_files.character) + 2) GLOB json_each.value))`)
    .all(JSON.stringify(DOCUMENTS), JSON.stringify(CHARACTER_DOCUMENTS)) as { path: string; content: Uint8Array }[];
  for (const row of rows) {
    const target = join(data, row.path);
    if (!existsSync(target)) writeDocument(target, unpack(row.content));
  }
  db.transaction(() => {
    for (const row of rows) db.query("DELETE FROM state_files WHERE path = ?1").run(row.path);
  })();
  return rows.length;
}

export function moveDocumentsOutOfDatabase(data: string): boolean {
  try {
    const moved = withStorage(data, (db) => adoptDocuments(db, data));
    if (moved > 0) shoreLog.info(`shore: moved ${String(moved)} files Shore keeps for itself out of ${databasePath(data)} into ${data}`);
    return true;
  } catch (error) {
    shoreLog.warn(`shore: could not move the files Shore keeps for itself out of ${databasePath(data)}, so they are kept there until a later start succeeds: ${String(error)}`);
    return false;
  }
}
