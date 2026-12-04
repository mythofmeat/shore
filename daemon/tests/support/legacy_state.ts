import type { Database } from "bun:sqlite";
import { join } from "node:path";

import { readDocument } from "../../src/storage/documents.ts";
import { LEFTOVERS_DIR } from "../../src/storage/legacy_state.ts";
import { pack, unpack, withStorage } from "../../src/storage/store.ts";

const LEGACY_SCHEMA = `
CREATE TABLE IF NOT EXISTS state_files (path TEXT PRIMARY KEY, character TEXT NOT NULL, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS state_collections (path TEXT PRIMARY KEY, format TEXT NOT NULL CHECK(format IN ('jsonl', 'array')));
CREATE TABLE IF NOT EXISTS state_lines (path TEXT NOT NULL, seq INTEGER NOT NULL, entry_key TEXT, content BLOB NOT NULL, PRIMARY KEY(path, seq), UNIQUE(path, entry_key)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS delete_state_collection AFTER DELETE ON state_files BEGIN
  DELETE FROM state_lines WHERE path = old.path;
  DELETE FROM state_collections WHERE path = old.path;
END;
`;

export function createLegacyTables(db: Database): void {
  db.run(LEGACY_SCHEMA);
}

export function legacyRow(data: string, path: string, content: string | Uint8Array, character = ""): void {
  withStorage(data, (db) => {
    db.run(LEGACY_SCHEMA);
    db.query("INSERT INTO state_files(path, character, content) VALUES (?1, ?2, ?3) ON CONFLICT(path) DO UPDATE SET character = excluded.character, content = excluded.content")
      .run(path, character, typeof content === "string" ? pack(content) : content);
  });
}

export function legacyLines(data: string, path: string, character: string, entries: readonly { text: string; key?: string }[], format: "jsonl" | "array" = "jsonl"): void {
  withStorage(data, (db) => db.transaction(() => {
    db.run(LEGACY_SCHEMA);
    db.query("INSERT OR REPLACE INTO state_files(path, character, content) VALUES (?1, ?2, ?3)").run(path, character, pack(format === "array" ? "[]" : ""));
    db.query("INSERT OR REPLACE INTO state_collections(path, format) VALUES (?1, ?2)").run(path, format);
    entries.forEach((entry, seq) => db.query("INSERT INTO state_lines(path, seq, entry_key, content) VALUES (?1, ?2, ?3, ?4)").run(path, seq, entry.key ?? null, pack(entry.text)));
  })());
}

const hasLegacy = (data: string): boolean => withStorage(data, (db) => db.query("SELECT 1 FROM sqlite_master WHERE name = 'state_files'").get() !== null);

export function readLegacyRow(data: string, path: string): string | undefined {
  if (!hasLegacy(data)) return undefined;
  return withStorage(data, (db) => {
    const row = db.query("SELECT content FROM state_files WHERE path = ?1").get(path) as { content: Uint8Array } | null;
    if (row === null) return undefined;
    if (db.query("SELECT 1 FROM state_collections WHERE path = ?1").get(path) === null) return unpack(row.content);
    return (db.query("SELECT content FROM state_lines WHERE path = ?1 ORDER BY seq").all(path) as { content: Uint8Array }[]).map((line) => unpack(line.content)).join("");
  });
}

export function legacyPaths(data: string, glob = "*"): string[] {
  if (!hasLegacy(data)) return [];
  return withStorage(data, (db) => (db.query("SELECT path FROM state_files WHERE path GLOB ?1 ORDER BY path").all(glob) as { path: string }[]).map((row) => row.path));
}

export const legacyStateKept = hasLegacy;

export const leftover = (data: string, path: string): string | undefined => readDocument(join(data, LEFTOVERS_DIR, path));
