import type { Database } from "bun:sqlite";

import { shoreLog } from "../log.ts";
import { replaceConversation } from "./conversations.ts";
import { hasLegacyState } from "./legacy_state.ts";
import { databasePath, unpack, withStorage } from "./store.ts";

const CONVERSATION_FILE = /^threads\/([^/]+)\/active\.jsonl$/;

export function adoptConversations(db: Database): number {
  if (!hasLegacyState(db)) return 0;
  return db.transaction(() => {
    const rows = db.query(`SELECT path, character, content FROM state_files
      WHERE character <> '' AND substr(path, 1, length(character) + 1) = character || '/' AND path GLOB '*/active.jsonl'`)
      .all() as { path: string; character: string; content: Uint8Array }[];
    let moved = 0;
    for (const row of rows) {
      const thread = CONVERSATION_FILE.exec(row.path.slice(row.character.length + 1))?.[1];
      if (thread === undefined) continue;
      const lines = db.query("SELECT content FROM state_lines WHERE path = ?1 ORDER BY seq").all(row.path) as { content: Uint8Array }[];
      const content = db.query("SELECT 1 FROM state_collections WHERE path = ?1").get(row.path) === null
        ? unpack(row.content)
        : lines.map((line) => unpack(line.content)).join("");
      replaceConversation(db, row.character, thread, content);
      db.query("DELETE FROM state_files WHERE path = ?1").run(row.path);
      moved += 1;
    }
    return moved;
  })();
}

export function moveConversationsOutOfFiles(data: string): boolean {
  try {
    const moved = withStorage(data, adoptConversations);
    if (moved > 0) shoreLog.info(`shore: moved ${String(moved)} conversations in ${databasePath(data)} into tables of their own`);
    return true;
  } catch (error) {
    shoreLog.warn(`shore: could not move the conversations in ${databasePath(data)} into their tables, so they are kept as they were until a later start succeeds: ${String(error)}`);
    return false;
  }
}
