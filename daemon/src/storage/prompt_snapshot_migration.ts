import type { Database } from "bun:sqlite";

import { MAIN_THREAD } from "../config/dirs.ts";
import { shoreLog } from "../log.ts";
import { hasLegacyState } from "./legacy_state.ts";
import { databasePath, unpack, withStorage } from "./store.ts";

const SNAPSHOT_FILE = /^(?:threads\/([^/]+)\/)?active_prompt\/(.+)$/;
const QUEUE_FILE = /^(?:threads\/([^/]+)\/)?deferred_edits\.jsonl$/;

export function adoptPromptSnapshots(db: Database): number {
  if (!hasLegacyState(db)) return 0;
  return db.transaction(() => {
    const rows = db.query(`SELECT path, character, content FROM state_files
      WHERE character <> '' AND substr(path, 1, length(character) + 1) = character || '/' AND (path GLOB '*/active_prompt/*' OR path GLOB '*/deferred_edits.jsonl')`)
      .all() as { path: string; character: string; content: Uint8Array }[];
    let moved = 0;
    for (const row of rows) {
      const rest = row.path.slice(row.character.length + 1);
      const snapshot = SNAPSHOT_FILE.exec(rest);
      const queue = QUEUE_FILE.exec(rest);
      if (snapshot !== null) {
        db.query("INSERT OR IGNORE INTO prompt_snapshots(character, thread, name, content) VALUES (?1, ?2, ?3, ?4)").run(row.character, snapshot[1] ?? MAIN_THREAD, snapshot[2] ?? "", row.content);
      } else if (queue !== null) {
        for (const line of unpack(row.content).split("\n").filter((queued) => queued !== "")) {
          const path = (JSON.parse(line) as { path?: unknown } | null)?.path;
          if (typeof path === "string") db.query("INSERT OR IGNORE INTO deferred_edits(character, thread, path) VALUES (?1, ?2, ?3)").run(row.character, queue[1] ?? MAIN_THREAD, path);
        }
      } else continue;
      db.query("DELETE FROM state_files WHERE path = ?1").run(row.path);
      moved += 1;
    }
    return moved;
  })();
}

export function movePromptSnapshotsOutOfFiles(data: string): boolean {
  try {
    const moved = withStorage(data, adoptPromptSnapshots);
    if (moved > 0) shoreLog.info(`shore: moved ${String(moved)} prompt snapshot files and edit queues in ${databasePath(data)} into tables of their own`);
    return true;
  } catch (error) {
    shoreLog.warn(`shore: could not move the prompt snapshots in ${databasePath(data)} into their tables, so they are kept as they were until a later start succeeds: ${String(error)}`);
    return false;
  }
}
