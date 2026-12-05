import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { writeDocument } from "./documents.ts";
import { unpack } from "./store.ts";

export const LEFTOVERS_DIR = "old-stored-files";

export const LEGACY_TABLES = `
CREATE TEMP TABLE state_files (path TEXT PRIMARY KEY, character TEXT NOT NULL, content BLOB NOT NULL);
CREATE TEMP TABLE state_collections (path TEXT PRIMARY KEY, format TEXT NOT NULL);
CREATE TEMP TABLE state_lines (path TEXT NOT NULL, seq INTEGER NOT NULL, entry_key TEXT, content BLOB NOT NULL, PRIMARY KEY(path, seq));
`;

export const hasLegacyState = (db: Database): boolean =>
  db.query("SELECT 1 FROM pragma_table_list WHERE name = 'state_files'").get() !== null;

export function keepLeftovers(db: Database, data: string): number {
  const rows = db.query("SELECT path, content FROM state_files WHERE path NOT GLOB 'shore/*' ORDER BY path").all() as { path: string; content: Uint8Array }[];
  for (const row of rows) {
    const lines = db.query("SELECT content FROM state_lines WHERE path = ?1 ORDER BY seq").all(row.path) as { content: Uint8Array }[];
    const content = db.query("SELECT 1 FROM state_collections WHERE path = ?1").get(row.path) === null
      ? unpack(row.content)
      : lines.map((line) => unpack(line.content)).join("");
    const target = join(data, LEFTOVERS_DIR, row.path);
    if (!existsSync(target)) writeDocument(target, content);
  }
  return rows.length;
}
