import { Database, type SQLQueryBindings } from "bun:sqlite";
import { existsSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { CHARACTER_ARCHIVES_SQL, HistoryStore } from "../engine/history_store.ts";
import { Ledger } from "../ledger/store.ts";
import { copyArchiveTables, HISTORY_TABLES } from "./archive_rows.ts";
import { adoptAgentState } from "./agent_state_migration.ts";
import { adoptConversations } from "./conversation_migration.ts";
import { adoptDocuments } from "./documents_migration.ts";
import { hasLegacyState, keepLeftovers, LEGACY_TABLES } from "./legacy_state.ts";
import { adoptPromptSnapshots } from "./prompt_snapshot_migration.ts";
import { openStorage, pack, unpack, STORAGE_SCHEMA } from "./store.ts";
import { refileHeartbeatEvents, renameHeartbeatCallTypes } from "./wake_names_migration.ts";
import { moveThreadFilesToPins } from "./thread_pins_migration.ts";

const CHARACTER_TABLES = ["agent_sessions", "agent_retired_sessions", "agent_transcripts", "prompt_snapshots", "deferred_edits", "conversations", "conversation_lines"];
const SCOPED_TABLES = ["call_attempts", "calls", "events", ...CHARACTER_TABLES];

export function exportUnifiedDatabase(path: string, character: string, output: string, maxBytes?: number): void {
  if (!existsSync(path)) openStorage(dirname(path)).close();
  const draft = `${output}.draft`;
  try {
    const source = new Database(path, { readonly: true });
    try {
      source.query("VACUUM INTO ?1").run(draft);
    }
    finally { source.close(); }
    Ledger.create(draft, undefined, false).close();
    HistoryStore.open(draft).close();
    const copy = new Database(draft);
    copy.run(STORAGE_SCHEMA);
    try {
      copy.query(`DELETE FROM history_alternatives WHERE message_id NOT IN
        (SELECT id FROM history_messages WHERE ${CHARACTER_ARCHIVES_SQL})`).run(character);
      for (const table of HISTORY_TABLES.filter((name) => !["history_blobs", "history_alternatives"].includes(name))) {
        copy.query(`DELETE FROM ${table} WHERE NOT ${CHARACTER_ARCHIVES_SQL}`).run(character);
      }
      for (const table of SCOPED_TABLES) {
        copy.query(`DELETE FROM ${table} WHERE character IS NOT ?1`).run(character);
      }
      if (hasLegacyState(copy)) copy.query("DELETE FROM state_files WHERE character IS NOT ?1").run(character);
      copy.run(`DELETE FROM pricing; DELETE FROM pricing_catalog_checks; DELETE FROM usage_budget_warnings;
        DELETE FROM history_blobs WHERE hash NOT IN
          (SELECT blocks_hash FROM history_messages UNION SELECT blocks_hash FROM history_alternatives);`);
    } finally { copy.close(); }
    const compacted = new Database(draft);
    try { compacted.query("VACUUM INTO ?1").run(output); }
    finally { compacted.close(); }
  } finally {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${draft}${suffix}`, { force: true });
  }
  if (maxBytes !== undefined && statSync(output).size > maxBytes) throw new Error("The character's database is too big to export through the browser");
}

export function importUnifiedDatabase(path: string, sourcePath: string, character: string, sourceData?: string, destinationData?: string): void {
  openStorage(dirname(path)).close();
  Ledger.create(path, undefined, false).close();
  HistoryStore.open(path).close();
  const source = new Database(sourcePath, { readonly: true });
  const destination = new Database(path);
  try {
    const present = (table: string) => source.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1").get(table) !== null;
    const legacy = hasLegacyState(source);
    for (const table of [...SCOPED_TABLES, ...(legacy ? ["state_files"] : [])].filter(present)) {
      if (source.query(`SELECT 1 FROM ${table} WHERE character IS NOT ?1 LIMIT 1`).get(character) !== null) {
        throw new Error("the export's database holds another character");
      }
    }
    for (const table of HISTORY_TABLES.filter((name) => !["history_blobs", "history_alternatives"].includes(name))) {
      if (source.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1").get(table) === null) continue;
      if (source.query(`SELECT 1 FROM ${table} WHERE NOT ${CHARACTER_ARCHIVES_SQL} LIMIT 1`).get(character) !== null) {
        throw new Error("the export's database holds another character");
      }
    }
    for (const table of ["history_segments", "history_messages"]) {
      if (destination.query(`SELECT 1 FROM ${table} WHERE ${CHARACTER_ARCHIVES_SQL} LIMIT 1`).get(character) !== null) throw new Error(`history already exists for ${character}`);
    }
    for (const table of SCOPED_TABLES) {
      if (destination.query(`SELECT 1 FROM ${table} WHERE character = ?1 LIMIT 1`).get(character) !== null) throw new Error(`stored data already exists for ${character}`);
    }
    destination.transaction(() => {
      for (const kind of ["history", "ledger"] as const) {
        copyArchiveTables(source, destination, kind);
      }
      if (legacy) copyLegacyState(source, destination, character);
      for (const row of source.query("SELECT character, kind, event_key, timestamp, content FROM events ORDER BY id").iterate() as Iterable<{ character: string; kind: string; event_key: string | null; timestamp: string; content: Uint8Array }>) {
        destination.query("INSERT INTO events(character, kind, event_key, timestamp, content) VALUES (?1, ?2, ?3, ?4, ?5)")
          .run(row.character, row.kind, row.event_key, row.timestamp, row.content);
      }
      for (const table of CHARACTER_TABLES.filter(present)) {
        for (const row of source.query(`SELECT * FROM ${table}`).iterate() as Iterable<Record<string, SQLQueryBindings>>) {
          const columns = Object.keys(row);
          destination.query(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...columns.map((column) => row[column] ?? null));
        }
      }
      adoptAgentState(destination);
      if (sourceData !== undefined && destinationData !== undefined) {
        relocateMediaReferences(destination, character, sourceData, destinationData);
      }
      renameHeartbeatCallTypes(destination);
      refileHeartbeatEvents(destination);
      moveThreadFilesToPins(destination);
      adoptPromptSnapshots(destination);
      adoptConversations(destination);
      if (legacy) {
        const data = destinationData ?? dirname(path);
        adoptDocuments(destination, data);
        keepLeftovers(destination, data);
      }
    })();
  } finally { source.close(); destination.close(); }
}

function copyLegacyState(source: Database, destination: Database, character: string): void {
  destination.run(LEGACY_TABLES);
  for (const row of source.query("SELECT path, character, content FROM state_files").iterate() as Iterable<{ path: string; character: string; content: Uint8Array }>) {
    destination.query("INSERT INTO state_files(path, character, content) VALUES (?1, ?2, ?3)").run(row.path, row.character, row.content);
  }
  for (const row of source.query("SELECT path, format FROM state_collections").all() as { path: string; format: string }[]) {
    if (destination.query("SELECT 1 FROM state_files WHERE path = ?1 AND character = ?2").get(row.path, character) === null) throw new Error("the export has a collection with no state file of its own");
    destination.query("INSERT INTO state_collections VALUES (?1, ?2)").run(row.path, row.format);
  }
  for (const row of source.query("SELECT path, seq, entry_key, content FROM state_lines").iterate() as Iterable<{ path: string; seq: number; entry_key: string | null; content: Uint8Array }>) {
    if (destination.query("SELECT 1 FROM state_collections WHERE path = ?1").get(row.path) === null) throw new Error("the export has a row with no collection of its own");
    destination.query("INSERT INTO state_lines VALUES (?1, ?2, ?3, ?4)").run(row.path, row.seq, row.entry_key, row.content);
  }
}

function relocateMediaReferences(db: Database, character: string, from: string, to: string): void {
  const rewrite = (content: string) => content.replaceAll(
    JSON.stringify(`${from}/media/${character}`).slice(1, -1),
    JSON.stringify(`${to}/media/${character}`).slice(1, -1),
  );
  for (const row of db.query("SELECT session_key FROM agent_sessions WHERE character = ?1").all(character) as { session_key: string }[]) {
    const parts = row.session_key.split("\u0000");
    if (parts[1] === `${from}/shore.db`) {
      parts[1] = `${to}/shore.db`;
      db.query("UPDATE agent_sessions SET session_key = ?1 WHERE session_key = ?2").run(parts.join("\u0000"), row.session_key);
    }
  }
  for (const row of db.query("SELECT session_id, subpath, seq, entry FROM agent_transcripts WHERE character = ?1").all(character) as { session_id: string; subpath: string; seq: number; entry: Uint8Array }[]) {
    const old = unpack(row.entry);
    const entry = rewrite(old);
    if (old !== entry) db.query("UPDATE agent_transcripts SET entry = ?1 WHERE character = ?2 AND session_id = ?3 AND subpath = ?4 AND seq = ?5").run(pack(entry), character, row.session_id, row.subpath, row.seq);
  }
  for (const row of db.query("SELECT thread, seq, content FROM conversation_lines WHERE character = ?1").all(character) as { thread: string; seq: number; content: Uint8Array }[]) {
    const old = unpack(row.content);
    const content = rewrite(old);
    if (old !== content) db.query("UPDATE conversation_lines SET content = ?1 WHERE character = ?2 AND thread = ?3 AND seq = ?4").run(pack(content), character, row.thread, row.seq);
  }
  for (const row of db.query("SELECT thread, name, content FROM prompt_snapshots WHERE character = ?1").all(character) as { thread: string; name: string; content: Uint8Array }[]) {
    const old = unpack(row.content);
    const content = rewrite(old);
    if (old !== content) db.query("UPDATE prompt_snapshots SET content = ?1 WHERE character = ?2 AND thread = ?3 AND name = ?4").run(pack(content), character, row.thread, row.name);
  }
  const legacy = hasLegacyState(db);
  const stored: (readonly [string, string, string])[] = [["events", "id", "content"], ["agent_sessions", "session_key", "record"], ...(legacy ? [["state_files", "path", "content"] as const] : [])];
  for (const [table, key, column] of stored) {
    for (const row of db.query(`SELECT ${key} AS key, ${column} AS content FROM ${table} WHERE character = ?1`).all(character) as { key: string | number; content: Uint8Array }[]) {
      const old = unpack(row.content);
      const content = rewrite(old);
      if (old !== content) db.query(`UPDATE ${table} SET ${column} = ?1 WHERE ${key} = ?2`).run(pack(content), row.key);
    }
  }
  if (legacy) {
    for (const row of db.query("SELECT path, seq, content FROM state_lines WHERE path IN (SELECT path FROM state_files WHERE character = ?1)").iterate(character) as Iterable<{ path: string; seq: number; content: Uint8Array }>) {
      const before = unpack(row.content);
      const after = rewrite(before);
      if (before !== after) db.query("UPDATE state_lines SET content = ?1 WHERE path = ?2 AND seq = ?3").run(pack(after), row.path, row.seq);
    }
  }
  for (const table of ["history_messages", "history_alternatives"]) {
    const condition = table === "history_messages" ? CHARACTER_ARCHIVES_SQL : `message_id IN (SELECT id FROM history_messages WHERE ${CHARACTER_ARCHIVES_SQL})`;
    for (const row of db.query(`SELECT rowid AS id, images FROM ${table} WHERE ${condition} AND images IS NOT NULL`).all(character) as { id: number; images: string }[]) {
      db.query(`UPDATE ${table} SET images = ?1 WHERE rowid = ?2`).run(rewrite(row.images), row.id);
    }
  }
}

export function removeStoredCharacter(path: string, character: string): void {
  HistoryStore.open(path).close();
  Ledger.create(path, undefined, false).close();
  const db = openStorage(dirname(path));
  try {
    db.transaction(() => {
      db.query(`DELETE FROM history_alternatives WHERE message_id IN
        (SELECT id FROM history_messages WHERE ${CHARACTER_ARCHIVES_SQL})`).run(character);
      for (const table of HISTORY_TABLES.filter(name => !["history_blobs", "history_alternatives"].includes(name))) {
        db.query(`DELETE FROM ${table} WHERE ${CHARACTER_ARCHIVES_SQL}`).run(character);
      }
      db.run(`DELETE FROM history_blobs WHERE hash NOT IN
        (SELECT blocks_hash FROM history_messages UNION SELECT blocks_hash FROM history_alternatives)`);
      for (const table of SCOPED_TABLES) db.query(`DELETE FROM ${table} WHERE character = ?1`).run(character);
    })();
  } finally { db.close(); }
}
