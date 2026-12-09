import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

import { markEveryMigrationDone } from "./migrations.ts";

const DATABASE_FILE = "shore.db";
export const databasePath = (data: string): string => join(data, DATABASE_FILE);

export const STORAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS migrations (
  name TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character TEXT NOT NULL,
  kind TEXT NOT NULL,
  event_key TEXT,
  timestamp TEXT NOT NULL,
  content BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS events_character_kind ON events(character, kind, id);
CREATE INDEX IF NOT EXISTS events_key ON events(character, kind, event_key, id);

CREATE TABLE IF NOT EXISTS reply_attempts (
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  attempt TEXT NOT NULL,
  asked TEXT CHECK(asked IN ('first', 'reroll', 'another_take', 'with_reason')),
  replaces TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(character, thread, attempt)
);
CREATE INDEX IF NOT EXISTS reply_attempts_attempt ON reply_attempts(attempt);
CREATE TABLE IF NOT EXISTS reply_marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  attempt TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('like', 'dislike')),
  phrase TEXT,
  reason TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS reply_marks_slot ON reply_marks(character, thread, attempt, coalesce(phrase, ''));

CREATE TABLE IF NOT EXISTS agent_sessions (
  session_key TEXT PRIMARY KEY,
  character TEXT NOT NULL,
  record BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_retired_sessions (
  session_id TEXT PRIMARY KEY,
  character TEXT NOT NULL,
  retired_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_transcripts (
  character TEXT NOT NULL,
  session_id TEXT NOT NULL,
  subpath TEXT NOT NULL,
  seq INTEGER NOT NULL,
  uuid TEXT,
  entry BLOB NOT NULL,
  PRIMARY KEY(character, session_id, subpath, seq),
  UNIQUE(character, session_id, subpath, uuid)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS prompt_snapshots (
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  name TEXT NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY(character, thread, name)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deferred_edits (
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY(character, thread, path)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS conversations (
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY(character, thread)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS turn_footprints (
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  turn TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY(character, thread, turn, kind, value)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS turn_footprints_at ON turn_footprints(character, thread, kind, at);
CREATE TABLE IF NOT EXISTS conversation_lines (
  character TEXT NOT NULL,
  thread TEXT NOT NULL,
  seq INTEGER NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY(character, thread, seq)
) WITHOUT ROWID;

DROP TABLE IF EXISTS storage_imports;
DROP TABLE IF EXISTS storage_import_rows;
`;

export function openStorage(data: string): Database {
  mkdirSync(data, { recursive: true });
  const db = new Database(databasePath(data), { create: true });
  try {
    chmodSync(databasePath(data), 0o600);
    db.run("PRAGMA busy_timeout = 5000; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = FAST;");
    const brandNew = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name IN ('migrations', 'state_files')").get() === null;
    db.run(STORAGE_SCHEMA);
    if (brandNew) markEveryMigrationDone(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const connections = new Map<string, { db: Database; dev: number; ino: number }>();
const MAX_CONNECTIONS = 32;

export function closeStorageConnections(): void {
  for (const entry of connections.values()) entry.db.close();
  connections.clear();
}

export function withStorage<T>(data: string, run: (db: Database) => T): T {
  const key = resolve(data);
  let entry = connections.get(key);
  if (entry !== undefined) {
    const stat = existsSync(databasePath(key)) ? statSync(databasePath(key)) : undefined;
    if (stat?.ino !== entry.ino || stat.dev !== entry.dev) {
      entry.db.close();
      connections.delete(key);
      entry = undefined;
    }
  }
  if (entry === undefined) {
    const db = openStorage(key);
    const stat = statSync(databasePath(key));
    entry = { db, dev: stat.dev, ino: stat.ino };
  }
  connections.delete(key);
  connections.set(key, entry);
  for (const [stale, open] of connections) {
    if (connections.size <= MAX_CONNECTIONS) break;
    open.db.close();
    connections.delete(stale);
  }
  return run(entry.db);
}

export const pack = (content: string): Uint8Array => zstdCompressSync(Buffer.from(content));
export const unpack = (content: Uint8Array): string => zstdDecompressSync(content).toString("utf8");

export function characterScope(characterDir: string): { data: string; character: string } {
  return { data: dirname(characterDir), character: basename(characterDir) };
}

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

export function readEvents(data: string, character: string, kind: string | readonly string[], count = 0, ids?: readonly string[]): string[] {
  return withStorage(data, (db) => {
    const params: SQLQueryBindings[] = [character, typeof kind === "string" ? kind : JSON.stringify(kind), count > 0 ? count : -1];
    const kinds = typeof kind === "string" ? "kind = ?2" : "kind IN (SELECT value FROM json_each(?2))";
    const filter = ids === undefined ? "" : " AND event_key IN (SELECT value FROM json_each(?4))";
    if (ids !== undefined) params.push(JSON.stringify(ids));
    const rows = db.query(`SELECT content FROM (
      SELECT id, content FROM events WHERE character = ?1 AND ${kinds}${filter}
      ORDER BY id DESC LIMIT ?3) ORDER BY id`).all(...params) as { content: Uint8Array }[];
    return rows.map((row) => unpack(row.content));
  });
}
