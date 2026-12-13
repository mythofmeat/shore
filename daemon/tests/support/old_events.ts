import type { Database } from "bun:sqlite";
import { pack, unpack, withStorage } from "../../src/storage/store.ts";

export interface StoredEvent {
  character: string;
  kind: string;
  key?: string | undefined;
  timestamp: string;
  content: string;
}

export function insertEvent(db: Database, event: StoredEvent): void {
  db.query(`INSERT INTO events(character, kind, event_key, timestamp, content)
    VALUES (?1, ?2, ?3, ?4, ?5)`)
    .run(event.character, event.kind, event.key ?? null, event.timestamp, pack(event.content));
}

export function readEvents(data: string, character: string, kind: string | readonly string[]): string[] {
  return withStorage(data, (db) => {
    const kinds = typeof kind === "string" ? [kind] : kind;
    const rows = db.query("SELECT content FROM events WHERE character = ?1 AND kind IN (SELECT value FROM json_each(?2)) ORDER BY id").all(character, JSON.stringify(kinds)) as { content: Uint8Array }[];
    return rows.map((row) => unpack(row.content));
  });
}
