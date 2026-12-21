import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

import { normalizeMessage } from "./message_store.ts";
import { alternativeVersionOf, versionOf } from "./versions.ts";
import { imageBlobs, imageCacheFor, withImageData, withImageReferences, type ImageBlobs } from "../storage/image_blobs.ts";
import { ImageLocator, imageDirsFor, loadedImage, storedImage, type ImageDirs, type StoredImageRef } from "../storage/image_locations.ts";
import { required } from "../util/required.ts";
import type {
  ContentBlock,
  ImageRef,
  Message,
  MessageAlternative,
  MessageNote,
  MessageOrigin,
} from "./types.ts";
import { characterTexts } from "../texts/texts.ts";
import { MAIN_THREAD } from "../config/dirs.ts";

export const HISTORY_DB_FILE = "shore.db";

const bumpRevision = (source: "NEW" | "OLD") =>
  `INSERT INTO history_archive_revision(character, revision) VALUES (${source}.character, 1)
     ON CONFLICT(character) DO UPDATE SET revision = revision + 1;`;

const ARCHIVE_REVISION_TRIGGERS = [
  ["messages_insert", "AFTER INSERT ON history_messages", "NEW"],
  ["messages_delete", "AFTER DELETE ON history_messages", "OLD"],
  [
    "messages_update",
    "AFTER UPDATE OF segment, ordinal, msg_id, blocks_hash ON history_messages",
    "NEW",
  ],
  ["segments_insert", "AFTER INSERT ON history_segments", "NEW"],
  ["segments_delete", "AFTER DELETE ON history_segments", "OLD"],
  ["segments_update", "AFTER UPDATE OF committed, excluded ON history_segments", "NEW"],
].map(([name, event, source]) =>
  `CREATE TRIGGER IF NOT EXISTS trg_archive_revision_${name} ${event} BEGIN
  ${bumpRevision(source as "NEW" | "OLD")}
END;`
).join("\n\n");

const HISTORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS history_blobs (
    hash       TEXT PRIMARY KEY,
    size       INTEGER NOT NULL,
    compressed INTEGER NOT NULL,
    data       BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS history_segments (
    character     TEXT    NOT NULL,
    idx           INTEGER NOT NULL,
    file          TEXT    NOT NULL,
    compacted_at  TEXT    NOT NULL,
    compaction_id TEXT,
    committed     INTEGER NOT NULL DEFAULT 1,
    memory_before TEXT,
    memory_after  TEXT,
    excluded      INTEGER NOT NULL DEFAULT 0,
    label         TEXT,
    note          TEXT,
    handover      TEXT,
    PRIMARY KEY (character, idx)
);

CREATE TABLE IF NOT EXISTS history_pending (
    character  TEXT PRIMARY KEY,
    segment    INTEGER NOT NULL,
    before_hash TEXT NOT NULL,
    after_hash  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS history_messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character    TEXT    NOT NULL,
    segment      INTEGER NOT NULL,
    ordinal      INTEGER NOT NULL,
    msg_id       TEXT    NOT NULL,
    role         TEXT    NOT NULL,
    timestamp    TEXT    NOT NULL,
    provider_key TEXT,
    model        TEXT,
    origin       TEXT,
    alt_index    INTEGER,
    alt_count    INTEGER,
    images       TEXT,
    blocks_hash  TEXT    NOT NULL,
    display_kind INTEGER NOT NULL,
    display_seq  INTEGER,
    is_user_turn INTEGER NOT NULL,
    version      TEXT,
    attempt      TEXT,
    notes        TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_history_messages_slot
    ON history_messages (character, segment, ordinal);

CREATE TABLE IF NOT EXISTS history_alternatives (
    message_id   INTEGER NOT NULL,
    ordinal      INTEGER NOT NULL,
    timestamp    TEXT    NOT NULL,
    provider_key TEXT,
    model        TEXT,
    images       TEXT,
    blocks_hash  TEXT    NOT NULL,
    version      TEXT,
    attempt      TEXT,
    PRIMARY KEY (message_id, ordinal)
);

CREATE TABLE IF NOT EXISTS history_thread_forks (
    character     TEXT    NOT NULL,
    fork_id       TEXT    NOT NULL,
    child         TEXT    NOT NULL,
    source        TEXT    NOT NULL,
    created_at    TEXT    NOT NULL,
    turn_count    INTEGER NOT NULL,
    handover      TEXT,
    PRIMARY KEY (character, fork_id)
);

CREATE INDEX IF NOT EXISTS idx_history_thread_forks_child
    ON history_thread_forks (character, child);

DROP TABLE IF EXISTS memory_coverage;

DROP TABLE IF EXISTS history_character_stats;

DROP TABLE IF EXISTS history_metadata;

CREATE TABLE IF NOT EXISTS history_archive_revision (
    character TEXT PRIMARY KEY,
    revision  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_messages_version ON history_messages (character, version);
CREATE UNIQUE INDEX IF NOT EXISTS idx_history_segments_operation ON history_segments (character, compaction_id) WHERE compaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_history_messages_display ON history_messages (character, display_seq, segment, ordinal);
CREATE INDEX IF NOT EXISTS idx_history_messages_turn ON history_messages (character, is_user_turn, display_seq);
CREATE INDEX IF NOT EXISTS idx_history_messages_msg_id ON history_messages (msg_id);
${ARCHIVE_REVISION_TRIGGERS}
`;

export interface SegmentEntry {
  file: string;
  compacted_at: string;
  compaction_id?: string;
  memory_before?: string;
  memory_after?: string;
  excluded?: boolean;
  label?: string;
  note?: string;
  handover?: string;
}

export interface SegmentRecord extends SegmentEntry {
  idx: number;
  turn_count: number;
  first_message_at: string | null;
  last_message_at: string | null;
}

export interface ArchivedCopy {
  msg_id: string;
  archiveKey: string;
  segment: number;
  excluded: boolean;
}

export interface ThreadForkRecord {
  fork_id: string;
  child: string;
  source: string;
  created_at: string;
  turn_count: number;
  handover?: string;
}

export interface ArchivedThreadName {
  thread: string;
  key: string;
}

export const CHARACTER_ARCHIVES_SQL = "(character = ?1 OR substr(character, 1, length(?1) + 1) = ?1 || '/')";

const FORK_OF_ARCHIVE_SQL = "character = ?1 AND child = ?2";

function forkOfArchive(archive: string): [character: string, thread: string] {
  const [character = "", thread = MAIN_THREAD] = archive.split("/");
  return [character, thread];
}

const ZSTD_LEVEL = 3;
const BLOB_RAW_UNDER = 256;
const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8");

interface BodyRow {
  images: string | null;
  blocks_hash: string;
  timestamp: string;
  provider_key: string | null;
  model: string | null;
  version: string | null;
  attempt: string | null;
}

interface MessageRow extends BodyRow {
  id: number;
  notes: string | null;
  msg_id: string;
  role: Message["role"];
  origin: MessageOrigin | null;
  alt_index: number | null;
  alt_count: number | null;
  segment: number;
}

export interface HistoryReadMetrics {
  segments_read: number;
  rows_read: number;
  decoded_body_bytes: number;
}

export interface HistoryDisplayBounds {
  start: number;
  end: number;
}

export interface HistoryDisplaySlice {
  messages: Message[];
  metrics: HistoryReadMetrics;
}

const DISPLAY_OTHER = 0;
const DISPLAY_ASSISTANT = 1;
const DISPLAY_TOOL_ASSISTANT = 2;
const DISPLAY_TOOL_RESULT = 3;

export function queryLastTimes(db: Database, character: string): { user: string | null; latest: string | null } {
  return db
    .query(
      `SELECT
         (SELECT m.timestamp
          FROM history_messages m
          JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
          WHERE m.character = ?1 AND s.committed = 1 AND m.is_user_turn = 1
            AND (m.origin IS NULL OR m.origin <> 'autonomous')
          ORDER BY m.display_seq DESC
          LIMIT 1) AS user,
         (SELECT m.timestamp
          FROM history_messages m
          JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
          WHERE m.character = ?1 AND s.committed = 1
          ORDER BY m.display_seq DESC
          LIMIT 1) AS latest`,
    )
    .get(character) as { user: string | null; latest: string | null };
}

export class HistoryStore {
  readonly #db: Database;
  readonly #data: string | undefined;

  constructor(db: Database, data?: string) {
    this.#db = db;
    this.#data = data;
    db.run(`PRAGMA auto_vacuum = INCREMENTAL;
             PRAGMA journal_mode = WAL;
             PRAGMA secure_delete = FAST;
             PRAGMA busy_timeout = 5000;`);
    db.run(HISTORY_SCHEMA);
    addAttemptColumns(db);
    addNotesColumn(db);
    addHandoverColumns(db);
    dropRowCounts(db);
  }

  static open(path: string): HistoryStore {
    const store = new HistoryStore(new Database(path, { create: true, readwrite: true }), dirname(path));
    try {
      chmodSync(path, 0o600);
    } catch {}
    return store;
  }

  static openInMemory(): HistoryStore {
    return new HistoryStore(new Database(":memory:"));
  }

  close(): void {
    this.#db.close();
  }

  putSegment(character: string, idx: number, entry: SegmentEntry, messages: Message[]): void {
    this.#db.transaction(() => {
      this.#replaceSegment(character, idx, entry, messages, true);
      this.#collectGarbage();
    })();
  }

  beginCompaction(
    character: string,
    entry: SegmentEntry,
    messages: Message[],
    activeBefore: string,
    activeAfter: string,
  ): number {
    return this.#db.transaction(() => {
      const pending = this.#db
        .query("SELECT 1 FROM history_pending WHERE character = ?1")
        .get(character);
      if (pending !== null) throw new PendingCompaction(character);
      const row = this.#db
        .query("SELECT COALESCE(MAX(idx), -1) + 1 AS idx FROM history_segments WHERE character = ?1")
        .get(character) as { idx: number };
      const idx = row.idx;
      this.#replaceSegment(character, idx, entry, messages, false);
      this.#db
        .query(
          `INSERT INTO history_pending (character, segment, before_hash, after_hash)
           VALUES (?1, ?2, ?3, ?4)`,
        )
        .run(character, idx, textHash(activeBefore), textHash(activeAfter));
      return idx;
    })();
  }

  finishCompaction(character: string, idx: number): void {
    this.#db.transaction(() => {
      this.#db
        .query("UPDATE history_segments SET committed = 1 WHERE character = ?1 AND idx = ?2")
        .run(character, idx);
      this.#db
        .query("DELETE FROM history_pending WHERE character = ?1 AND segment = ?2")
        .run(character, idx);
    })();
  }

  abortCompaction(character: string, idx: number): void {
    this.#db.transaction(() => {
      this.#deleteSegment(character, idx);
      this.#db
        .query("DELETE FROM history_pending WHERE character = ?1 AND segment = ?2")
        .run(character, idx);
      this.#collectGarbage();
    })();
  }

  recoverPending(character: string, activeContent: string): void {
    const row = this.#db
      .query(
        `SELECT segment, before_hash, after_hash FROM history_pending
         WHERE character = ?1`,
      )
      .get(character) as
      | { segment: number; before_hash: string; after_hash: string }
      | null;
    if (row === null) return;
    const actual = textHash(activeContent);
    if (actual === row.after_hash) {
      this.finishCompaction(character, row.segment);
      return;
    }
    if (actual === row.before_hash) {
      this.abortCompaction(character, row.segment);
      return;
    }
    throw new PendingCompactionConflict(character);
  }

  pendingCompactionSegment(character: string): number | undefined {
    const row = this.#db
      .query("SELECT segment FROM history_pending WHERE character = ?1")
      .get(character) as { segment: number } | null;
    return row?.segment ?? undefined;
  }

  hasSegment(character: string, idx: number): boolean {
    return this.#db
      .query(
        `SELECT 1 FROM history_segments
         WHERE character = ?1 AND idx = ?2 AND committed = 1`,
      )
      .get(character, idx) !== null;
  }

  hasCompactionOperation(character: string, operationId: string): boolean {
    return this.#db
      .query(
        `SELECT 1 FROM history_segments
         WHERE character = ?1 AND compaction_id = ?2 AND committed = 1`,
      )
      .get(character, operationId) !== null;
  }

  segmentCount(character: string): number {
    const row = this.#db
      .query(
        "SELECT COUNT(*) AS n FROM history_segments WHERE character = ?1 AND committed = 1",
      )
      .get(character) as { n: number };
    return row.n;
  }

  segmentDisplayBounds(character: string, idx: number): HistoryDisplayBounds | undefined {
    const row = this.#db
      .query(
        `SELECT MIN(m.display_seq) AS first, MAX(m.display_seq) AS last
         FROM history_messages m
         JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
         WHERE m.character = ?1 AND m.segment = ?2 AND s.committed = 1
           AND m.display_seq IS NOT NULL`,
      )
      .get(character, idx) as { first: null; last: null } | { first: number; last: number };
    if (row.first === null) return undefined;
    return { start: row.first, end: row.last + 1 };
  }

  segmentTurnCount(character: string, idx: number): number {
    return this.#committedSegmentTurnCount(character, idx);
  }

  segmentStartForTurns(character: string, idx: number, end: number, turns: number): number {
    if (turns <= 0) return end;
    const row = this.#db
      .query(
        `SELECT m.display_seq
         FROM history_messages m
         JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
         WHERE m.character = ?1 AND m.segment = ?2 AND s.committed = 1 AND m.is_user_turn = 1
           AND m.display_seq < ?3
         ORDER BY m.display_seq DESC
         LIMIT 1 OFFSET ?4`,
      )
      .get(character, idx, end, turns - 1) as { display_seq: number } | null;
    return row?.display_seq ?? 0;
  }

  lastTimes(character: string): { user: string | null; latest: string | null } {
    return queryLastTimes(this.#db, character);
  }

  userTurnTimes(character: string): string[] {
    const rows = this.#db
      .query(
        `SELECT m.timestamp
         FROM history_messages m
         JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
         WHERE m.character = ?1 AND s.committed = 1 AND m.is_user_turn = 1
           AND (m.origin IS NULL OR m.origin <> 'autonomous')`,
      )
      .values(character) as [string][];
    return rows.map(([timestamp]) => timestamp);
  }

  archiveDigest(character: string): string {
    const row = this.#db
      .query("SELECT revision FROM history_archive_revision WHERE character = ?1")
      .get(character) as { revision: number } | null;
    return `rev:${row?.revision ?? 0}`;
  }

  segmentStamps(character: string): Map<number, string> {
    const rows = this.#db
      .query(`SELECT m.segment, m.ordinal, m.msg_id, m.blocks_hash || ' ' || coalesce(m.attempt, '') || ' ' ||
          coalesce((SELECT group_concat(coalesce(a.attempt, ''), ' ' ORDER BY a.ordinal) FROM history_alternatives a WHERE a.message_id = m.id), '')
        FROM history_messages m WHERE m.character = ?1 ORDER BY m.segment, m.ordinal`)
      .values(character) as [number, number, string, string][];
    const hashes = new Map<number, ReturnType<typeof createHash>>();
    for (const [segment, ordinal, msgId, blocks] of rows) {
      let hash = hashes.get(segment);
      if (hash === undefined) {
        hash = createHash("sha256");
        hashes.set(segment, hash);
      }
      hash.update(`${String(ordinal)}\0${msgId}\0${blocks}\0`);
    }
    return new Map([...hashes].map(([segment, hash]) => [segment, hash.digest("base64url")]));
  }

  entries(character: string): SegmentRecord[] {
    return this.#segmentRecords("ORDER BY s.idx", character);
  }

  entry(character: string, idx: number): SegmentRecord | undefined {
    return this.#segmentRecords("AND s.idx = ?2", character, idx)[0];
  }

  latestEntry(character: string): SegmentRecord | undefined {
    return this.#segmentRecords("ORDER BY s.idx DESC LIMIT 1", character)[0];
  }

  entryBefore(character: string, idx: number): SegmentRecord | undefined {
    return this.#segmentRecords("AND s.idx < ?2 ORDER BY s.idx DESC LIMIT 1", character, idx)[0];
  }

  entryAfter(character: string, idx: number): SegmentRecord | undefined {
    return this.#segmentRecords("AND s.idx > ?2 ORDER BY s.idx LIMIT 1", character, idx)[0];
  }

  #segmentRecords(clause: string, character: string, idx?: number): SegmentRecord[] {
    const query = this.#db.query(
      `SELECT s.idx, s.file, s.compacted_at, s.compaction_id,
              s.memory_before, s.memory_after, s.excluded, s.label, s.note, s.handover,
              (SELECT COUNT(*) FROM history_messages m INDEXED BY idx_history_messages_slot
               WHERE m.character = s.character AND m.segment = s.idx AND m.is_user_turn = 1) AS turn_count,
              (SELECT m.timestamp FROM history_messages m
               WHERE m.character = s.character AND m.segment = s.idx
               ORDER BY m.ordinal ASC LIMIT 1) AS first_message_at,
              (SELECT m.timestamp FROM history_messages m
               WHERE m.character = s.character AND m.segment = s.idx
               ORDER BY m.ordinal DESC LIMIT 1) AS last_message_at
       FROM history_segments s
       WHERE s.character = ?1 AND s.committed = 1 ${clause}`,
    );
    const rows = (idx === undefined ? query.all(character) : query.all(character, idx)) as (Omit<SegmentRecord,
      "compaction_id" | "memory_before" | "memory_after" | "excluded" | "label" | "note" | "handover"
    > & {
      compaction_id: string | null;
      memory_before: string | null;
      memory_after: string | null;
      excluded: number;
      label: string | null;
      note: string | null;
      handover: string | null;
    })[];
    return rows.map((row) => ({
      idx: row.idx,
      file: row.file,
      turn_count: row.turn_count,
      compacted_at: row.compacted_at,
      first_message_at: row.first_message_at,
      last_message_at: row.last_message_at,
      ...(row.compaction_id === null ? {} : { compaction_id: row.compaction_id }),
      ...(row.memory_before === null ? {} : { memory_before: row.memory_before }),
      ...(row.memory_after === null ? {} : { memory_after: row.memory_after }),
      ...(row.excluded === 0 ? {} : { excluded: true }),
      ...(row.label === null ? {} : { label: row.label }),
      ...(row.note === null ? {} : { note: row.note }),
      ...(row.handover === null ? {} : { handover: row.handover }),
    }));
  }

  purgeSegmentMessages(character: string, idx: number, msgIds?: readonly string[]): Message[] {
    return this.#db.transaction(() => {
      const messages = this.readSegment(character, idx);
      const doomed = msgIds === undefined ? messages : messages.filter((message) => msgIds.includes(message.msg_id));
      if (doomed.length === 0) return [];
      const { idx: _idx, turn_count: _turns, first_message_at: _first, last_message_at: _last, label, note, handover, excluded, ...rest } = required(this.entry(character, idx));
      const whole = doomed.length === messages.length;
      const kept: SegmentEntry = whole ? { ...rest, excluded: true } : {
        ...rest,
        ...(excluded === true ? { excluded } : {}),
        ...(label === undefined ? {} : { label }),
        ...(note === undefined ? {} : { note }),
        ...(handover === undefined ? {} : { handover }),
      };
      this.#replaceSegment(character, idx, kept, messages.filter((message) => !doomed.includes(message)), true);
      this.#collectGarbage();
      return doomed;
    })();
  }

  replaceSegmentMessages(character: string, idx: number, replacements: readonly Message[]): number {
    return this.#db.transaction(() => {
      const by = new Map(replacements.map((message) => [message.msg_id, message]));
      const messages = this.readSegment(character, idx);
      const replaced = messages.filter((message) => by.has(message.msg_id)).length;
      if (replaced === 0) return 0;
      const { idx: _idx, turn_count: _turns, first_message_at: _first, last_message_at: _last, ...entry } = required(this.entry(character, idx));
      this.#replaceSegment(character, idx, entry, messages.map((message) => by.get(message.msg_id) ?? message), true);
      this.#collectGarbage();
      return replaced;
    })();
  }

  imagesNamed(character: string, name: string): boolean {
    return this.#db.query(`SELECT 1 FROM history_messages WHERE ${CHARACTER_ARCHIVES_SQL} AND instr(images, ?2) > 0
      UNION ALL SELECT 1 FROM history_alternatives a JOIN history_messages m ON m.id = a.message_id WHERE ${CHARACTER_ARCHIVES_SQL.replaceAll("character", "m.character")} AND instr(a.images, ?2) > 0
      LIMIT 1`).get(character, name) !== null;
  }

  setExcluded(character: string, idx: number, excluded: boolean): boolean {
    return this.#db.query(
      `UPDATE history_segments SET excluded = ?3
       WHERE character = ?1 AND idx = ?2 AND committed = 1`,
    ).run(character, idx, excluded).changes > 0;
  }

  setAllExcluded(character: string, excluded: boolean): number {
    return this.#db.query(
      `UPDATE history_segments SET excluded = ?2
       WHERE character = ?1 AND committed = 1 AND excluded != ?2`,
    ).run(character, excluded ? 1 : 0).changes;
  }

  recordThreadFork(character: string, record: ThreadForkRecord): void {
    this.#db
      .query(
        `INSERT INTO history_thread_forks
             (character, fork_id, child, source, created_at, turn_count, handover)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (character, fork_id) DO UPDATE SET
           child = excluded.child,
           source = excluded.source,
           created_at = excluded.created_at,
           turn_count = excluded.turn_count,
           handover = excluded.handover`,
      )
      .run(
        character,
        record.fork_id,
        record.child,
        record.source,
        record.created_at,
        record.turn_count,
        record.handover ?? null,
      );
  }

  threadForks(character: string): ThreadForkRecord[] {
    return this.#db
      .query(
        `SELECT fork_id, child, source, created_at, turn_count
         FROM history_thread_forks WHERE character = ?1
         ORDER BY created_at, fork_id`,
      )
      .all(character) as ThreadForkRecord[];
  }

  forgetThreadFork(character: string, forkId: string): void {
    this.#db
      .query("DELETE FROM history_thread_forks WHERE character = ?1 AND fork_id = ?2")
      .run(character, forkId);
  }

  moveArchive(character: string, from: ArchivedThreadName, to: ArchivedThreadName): void {
    this.#db.transaction(() => {
      if (this.#db.query("SELECT 1 FROM history_segments WHERE character = ?1 LIMIT 1").get(to.key) !== null) {
        throw new Error(`archive ${to.key} already holds history`);
      }
      for (const table of ["history_segments", "history_messages", "history_pending"]) {
        this.#db.query(`UPDATE ${table} SET character = ?2 WHERE character = ?1`).run(from.key, to.key);
      }
      for (const column of ["child", "source"]) {
        this.#db.query(`UPDATE history_thread_forks SET ${column} = ?3 WHERE character = ?1 AND ${column} = ?2`).run(character, from.thread, to.thread);
      }
      for (const key of [from.key, to.key]) {
        this.#db.query(`INSERT INTO history_archive_revision(character, revision) VALUES (?1, 1)
          ON CONFLICT(character) DO UPDATE SET revision = revision + 1`).run(key);
      }
    })();
  }

  archivedCopies(character: string, msgIds: readonly string[]): ArchivedCopy[] {
    const rows = this.#db.query(
      `SELECT DISTINCT m.msg_id, m.character, m.segment, s.excluded
       FROM history_messages m
       JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
       WHERE m.msg_id IN (SELECT value FROM json_each(?2)) AND s.committed = 1
         AND (m.character = ?1 OR substr(m.character, 1, length(?1) + 1) = ?1 || '/')
       ORDER BY m.character, m.segment`,
    ).all(character, JSON.stringify(msgIds)) as { msg_id: string; character: string; segment: number; excluded: number }[];
    return rows.map((row) => ({ msg_id: row.msg_id, archiveKey: row.character, segment: row.segment, excluded: row.excluded !== 0 }));
  }

  archiveKeys(character: string): string[] {
    return (this.#db.query(
      `SELECT DISTINCT s.character FROM history_segments s
       WHERE ${CHARACTER_ARCHIVES_SQL} AND s.committed = 1 ORDER BY s.character`,
    ).all(character) as { character: string }[]).map((row) => row.character);
  }

  setLabel(character: string, idx: number, label: string | null): boolean {
    return this.#db
      .query(
        `UPDATE history_segments SET label = ?3, excluded = excluded
         WHERE character = ?1 AND idx = ?2 AND committed = 1`,
      )
      .run(character, idx, label).changes > 0;
  }

  setNote(character: string, idx: number, note: string | null): boolean {
    return this.#db
      .query(
        `UPDATE history_segments SET note = ?3, excluded = excluded
         WHERE character = ?1 AND idx = ?2 AND committed = 1`,
      )
      .run(character, idx, note).changes > 0;
  }

  setHandover(character: string, idx: number, handover: string | null): boolean {
    return this.#db
      .query(
        `UPDATE history_segments SET handover = ?3, excluded = excluded
         WHERE character = ?1 AND idx = ?2 AND committed = 1`,
      )
      .run(character, idx, handover).changes > 0;
  }

  forkHandover(archive: string): string | undefined {
    const row = this.#db.query(`SELECT handover FROM history_thread_forks WHERE ${FORK_OF_ARCHIVE_SQL} ORDER BY created_at DESC LIMIT 1`)
      .get(...forkOfArchive(archive)) as { handover: string | null } | null;
    return row?.handover ?? undefined;
  }

  setForkHandover(archive: string, handover: string | null): boolean {
    return this.#db.query(`UPDATE history_thread_forks SET handover = ?3 WHERE ${FORK_OF_ARCHIVE_SQL}`).run(...forkOfArchive(archive), handover).changes > 0;
  }

  replyOrdinals(character: string, msgId: string): { segment: number; ordinals: number[] } | undefined {
    const row = this.#db.query(
      `SELECT m.segment, m.ordinal FROM history_messages m
       JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
       WHERE m.character = ?1 AND m.msg_id = ?2 AND s.committed = 1
       ORDER BY m.segment DESC, m.ordinal DESC LIMIT 1`,
    ).get(character, msgId) as { segment: number; ordinal: number } | null;
    if (row === null) return undefined;
    const ordinals = this.#db.query(
      `SELECT m.ordinal FROM history_messages m
       WHERE m.character = ?1 AND m.segment = ?2
         AND NOT EXISTS (
           SELECT 1 FROM history_messages u
           WHERE u.character = ?1 AND u.segment = ?2 AND u.is_user_turn = 1
             AND u.ordinal BETWEEN min(m.ordinal, ?3) AND max(m.ordinal, ?3))
       ORDER BY m.ordinal`,
    ).all(character, row.segment, row.ordinal) as { ordinal: number }[];
    return { segment: row.segment, ordinals: ordinals.map((found) => found.ordinal) };
  }

  stampAttempt(character: string, msgId: string, ordinal: number | undefined, shown: boolean, attempt: string): string {
    return this.#db.transaction(() => {
      const row = this.#db.query(
        `SELECT m.id FROM history_messages m
         JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
         WHERE m.character = ?1 AND m.msg_id = ?2 AND s.committed = 1
         ORDER BY m.segment DESC, m.ordinal DESC LIMIT 1`,
      ).get(character, msgId) as { id: number } | null;
      if (row === null) throw new Error(`no message ${msgId} in ${character}'s segments`);
      let stamped = attempt;
      if (ordinal !== undefined) {
        this.#db.query("UPDATE history_alternatives SET attempt = ?3 WHERE message_id = ?1 AND ordinal = ?2 AND attempt IS NULL").run(row.id, ordinal, attempt);
        const held = this.#db.query("SELECT attempt FROM history_alternatives WHERE message_id = ?1 AND ordinal = ?2").get(row.id, ordinal) as { attempt: string | null } | null;
        if (held === null || held.attempt === null) throw new Error(`no attempt ${String(ordinal + 1)} on message ${msgId} in a segment`);
        stamped = held.attempt;
      }
      if (shown) this.#db.query("UPDATE history_messages SET attempt = ?2 WHERE id = ?1 AND attempt IS NULL").run(row.id, stamped);
      this.#db.query(`INSERT INTO history_archive_revision(character, revision) VALUES (?1, 1)
        ON CONFLICT(character) DO UPDATE SET revision = revision + 1`).run(character);
      return ordinal === undefined
        ? (this.#db.query("SELECT attempt FROM history_messages WHERE id = ?1").get(row.id) as { attempt: string }).attempt
        : stamped;
    })();
  }

  readSegment(character: string, idx: number): Message[] {
    const rows = this.#db
      .query(
        `SELECT id, msg_id, role, timestamp, provider_key, model, origin, segment,
                alt_index, alt_count, images, blocks_hash, version, attempt, notes
         FROM history_messages
         WHERE character = ?1 AND segment = ?2
           AND EXISTS (
             SELECT 1 FROM history_segments
             WHERE character = ?1 AND idx = ?2 AND committed = 1
           )
         ORDER BY ordinal`,
      )
      .all(character, idx) as MessageRow[];

    return this.#messagesFromRows(rows, character);
  }

  readSegmentOrdinals(character: string, idx: number, ordinals: readonly number[]): Map<number, Message> {
    const rows = this.#db
      .query(
        `SELECT id, msg_id, role, timestamp, provider_key, model, origin, segment, ordinal,
                alt_index, alt_count, images, blocks_hash, version, attempt, notes
         FROM history_messages
         WHERE character = ?1 AND segment = ?2
           AND ordinal IN (SELECT value FROM json_each(?3))
           AND EXISTS (
             SELECT 1 FROM history_segments
             WHERE character = ?1 AND idx = ?2 AND committed = 1
           )`,
      )
      .all(character, idx, JSON.stringify(ordinals)) as (MessageRow & { ordinal: number })[];

    const messages = this.#messagesFromRows(rows, character);
    return new Map(rows.map((row, i) => [row.ordinal, required(messages[i])]));
  }

  readSegmentDisplayRange(character: string, idx: number, start: number, end: number): HistoryDisplaySlice {
    const rows = this.#db
      .query(
        `SELECT m.id, m.msg_id, m.role, m.timestamp, m.provider_key, m.model, m.origin,
                m.segment, m.alt_index, m.alt_count, m.images, m.blocks_hash, m.version, m.attempt, m.notes
         FROM history_messages m
         JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
         WHERE m.character = ?1 AND m.segment = ?2 AND s.committed = 1
           AND m.display_seq >= ?3 AND m.display_seq < ?4
         ORDER BY m.ordinal`,
      )
      .all(character, idx, start, end) as MessageRow[];

    const metrics: HistoryReadMetrics = { segments_read: rows.length === 0 ? 0 : 1, rows_read: rows.length, decoded_body_bytes: 0 };
    return { messages: this.#messagesFromRows(rows, character, metrics), metrics };
  }

  #messagesFromRows(rows: MessageRow[], character: string, metrics?: HistoryReadMetrics): Message[] {
    const altQuery = this.#db.query(
      `SELECT timestamp, provider_key, model, images, blocks_hash, version, attempt
       FROM history_alternatives WHERE message_id = ?1 ORDER BY ordinal`,
    );

    return rows.map((row) => {
      const { blocks, images } = this.#body(row, character, metrics);
      const message: Message = {
        msg_id: row.msg_id,
        role: row.role,
        content: "",
        images,
        content_blocks: blocks,
        timestamp: row.timestamp,
      };
      if (row.alt_index !== null) message.alt_index = row.alt_index;
      if (row.alt_count !== null) message.alt_count = row.alt_count;
      if (row.provider_key !== null) message.provider_key = row.provider_key;
      if (row.model !== null) message.model = row.model;
      if (row.origin !== null) message.origin = row.origin;
      if (row.version !== null) message.version = row.version;
      if (row.attempt !== null) message.attempt = row.attempt;
      if (row.notes !== null) message.notes = JSON.parse(row.notes) as MessageNote[];

      const altRows = altQuery.all(row.id) as BodyRow[];
      if (altRows.length > 0) {
        message.alternatives = altRows.map((alt) => this.#alternative(alt, character, metrics));
      }
      return normalizeMessage(message);
    });
  }

  #insertMessage(character: string, segment: number, ordinal: number, message: Message, storedImages: (images: ImageRef[] | undefined) => string | null): void {
    const blocksHash = this.#storeBlob(utf8.encode(JSON.stringify(this.#referenced(character, message.content_blocks))));
    const kind = displayKind(message);
    this.#db
      .query(
        `INSERT INTO history_messages
             (character, segment, ordinal, msg_id, role, timestamp,
              provider_key, model, origin, alt_index, alt_count, images, blocks_hash,
              display_kind, display_seq, is_user_turn, version, attempt, notes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, NULL, ?15, ?16, ?17, ?18)`,
      )
      .run(
        character,
        segment,
        ordinal,
        message.msg_id,
        message.role,
        message.timestamp,
        message.provider_key ?? null,
        message.model ?? null,
        message.origin ?? null,
        message.alt_index ?? null,
        message.alt_count ?? null,
        storedImages(message.images),
        blocksHash,
        kind,
        message.role === "user" && kind !== DISPLAY_TOOL_RESULT ? 1 : 0,
        versionOf(message) ?? null,
        message.attempt ?? null,
        message.notes === undefined ? null : JSON.stringify(message.notes),
      );

    if (message.alternatives === undefined || message.alternatives.length === 0) return;
    const messageId = (this.#db.query("SELECT last_insert_rowid() AS id").get() as { id: number })
      .id;
    const insertAlt = this.#db.query(
      `INSERT INTO history_alternatives
           (message_id, ordinal, timestamp, provider_key, model, images, blocks_hash, version, attempt)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    );
    message.alternatives.forEach((alternative, altOrdinal) => {
      insertAlt.run(
        messageId,
        altOrdinal,
        alternative.timestamp,
        alternative.provider_key ?? null,
        alternative.model ?? null,
        storedImages(alternative.images),
        this.#storeBlob(utf8.encode(JSON.stringify(this.#referenced(character, alternative.content_blocks)))),
        alternativeVersionOf(alternative) ?? null,
        alternative.attempt ?? null,
      );
    });
  }

  #replaceSegment(
    character: string,
    idx: number,
    entry: SegmentEntry,
    messages: Message[],
    committed: boolean,
  ): void {
    const normalizedMessages = messages.map((message) => normalizeMessage(message));
    this.#deleteSegment(character, idx);
    this.#db
      .query(
        `INSERT INTO history_segments
             (character, idx, file, compacted_at, compaction_id, committed,
              memory_before, memory_after, excluded, label, note, handover)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT (character, idx) DO UPDATE SET
           file = excluded.file,
           compacted_at = excluded.compacted_at,
           compaction_id = excluded.compaction_id,
           committed = excluded.committed,
           memory_before = excluded.memory_before,
           memory_after = excluded.memory_after,
           excluded = excluded.excluded,
           label = excluded.label,
           note = excluded.note,
           handover = excluded.handover`,
      )
      .run(
        character,
        idx,
        entry.file,
        entry.compacted_at,
        entry.compaction_id ?? null,
        committed,
        entry.memory_before ?? null,
        entry.memory_after ?? null,
        entry.excluded === true,
        entry.label ?? null,
        entry.note ?? null,
        entry.handover ?? null,
      );
    const images = this.#imageColumnWriter(character);
    normalizedMessages.forEach((message, ordinal) => {
      this.#insertMessage(character, idx, ordinal, message, images);
    });
    reindexDisplayMetadata(this.#db, character, idx);
  }

  #deleteSegment(character: string, idx: number): void {
    const stale = this.#db
      .query("SELECT id FROM history_messages WHERE character = ?1 AND segment = ?2")
      .all(character, idx) as { id: number }[];
    const dropAlts = this.#db.query("DELETE FROM history_alternatives WHERE message_id = ?1");
    for (const row of stale) dropAlts.run(row.id);
    this.#db
      .query("DELETE FROM history_messages WHERE character = ?1 AND segment = ?2")
      .run(character, idx);
    this.#db
      .query("DELETE FROM history_segments WHERE character = ?1 AND idx = ?2")
      .run(character, idx);
  }

  #committedSegmentTurnCount(character: string, idx: number): number {
    const row = this.#db
      .query(
        `SELECT COUNT(*) AS n
         FROM history_messages m
         JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
         WHERE m.character = ?1 AND m.segment = ?2 AND s.committed = 1
           AND m.is_user_turn = 1`,
      )
      .get(character, idx) as { n: number };
    return row.n;
  }

  #alternative(row: BodyRow, character: string, metrics?: HistoryReadMetrics): MessageAlternative {
    const body = this.#body(row, character, metrics);
    return {
      content: "",
      images: body.images,
      content_blocks: body.blocks,
      timestamp: row.timestamp,
      ...(row.provider_key === null ? {} : { provider_key: row.provider_key }),
      ...(row.model === null ? {} : { model: row.model }),
      ...(row.version === null ? {} : { version: row.version }),
      ...(row.attempt === null ? {} : { attempt: row.attempt }),
    };
  }

  #body(
    row: BodyRow,
    character: string,
    metrics?: HistoryReadMetrics,
  ): { blocks: ContentBlock[]; images: ImageRef[] } {
    const bytes = this.#loadBlob(row.blocks_hash);
    if (bytes === null) throw new MissingBody(row.blocks_hash);
    if (metrics !== undefined) {
      metrics.decoded_body_bytes += bytes.byteLength;
      if (row.images !== null) metrics.decoded_body_bytes += utf8.encode(row.images).byteLength;
    }
    const blocks = withImageData(JSON.parse(decoder.decode(bytes)) as ContentBlock[], this.#blobs(character), () => characterTexts(character));
    const images = row.images === null ? [] : this.#loadedImages(row.images, character);
    return { blocks, images };
  }

  #imageDirs(character: string): ImageDirs | undefined {
    return this.#data === undefined ? undefined : imageDirsFor(this.#data, character);
  }

  #loadedImages(column: string, character: string): ImageRef[] {
    const dirs = this.#imageDirs(character);
    return (JSON.parse(column) as StoredImageRef[]).map((image) => loadedImage(image, dirs));
  }

  #imageColumnWriter(character: string): (images: ImageRef[] | undefined) => string | null {
    const dirs = this.#imageDirs(character);
    if (dirs === undefined) return imagesColumn;
    const locator = new ImageLocator(dirs);
    return (images) => imagesColumn(images?.map((image) => {
      if (image.path === "" || !isAbsolute(image.path)) return image;
      const located = locator.locate(image);
      return storedImage(located.location === "missing" ? image : located.image, dirs);
    }));
  }

  #blobs(character: string): ImageBlobs | undefined {
    const cache = this.#data === undefined ? undefined : imageCacheFor(this.#data);
    return cache === undefined ? undefined : imageBlobs(cache, character, false);
  }

  #referenced(character: string, blocks: ContentBlock[]): ContentBlock[] {
    const blobs = this.#blobs(character);
    return blobs === undefined ? blocks : withImageReferences(blocks, blobs);
  }

  referenceInlineImages(cache: string): number {
    const hashes = (this.#db.query("SELECT hash FROM history_blobs ORDER BY hash").all() as { hash: string }[]).map((row) => row.hash);
    const replace = this.#db.transaction((hash: string) => this.#referenceBodyImages(hash, cache));
    const changed = hashes.filter((hash) => replace(hash)).length;
    if (changed > 0) this.#collectGarbage();
    return changed;
  }

  #referenceBodyImages(hash: string, cache: string): boolean {
    let blocks: unknown;
    try {
      blocks = JSON.parse(decoder.decode(required(this.#loadBlob(hash))));
    } catch {}
    const characters = this.#db
      .query(
        `SELECT character FROM history_messages WHERE blocks_hash = ?1
         UNION SELECT m.character FROM history_alternatives a
           JOIN history_messages m ON m.id = a.message_id WHERE a.blocks_hash = ?1`,
      )
      .all(hash) as { character: string }[];
    let referenced = blocks;
    for (const { character } of characters) referenced = withImageReferences(blocks, imageBlobs(cache, character, false));
    if (referenced === blocks) return false;
    const fresh = this.#storeBlob(utf8.encode(JSON.stringify(referenced)));
    this.#db.query("UPDATE history_messages SET blocks_hash = ?1 WHERE blocks_hash = ?2").run(fresh, hash);
    this.#db.query("UPDATE history_alternatives SET blocks_hash = ?1 WHERE blocks_hash = ?2").run(fresh, hash);
    return true;
  }

  #storeBlob(bytes: Uint8Array): string {
    const hash = createHash("sha256").update(bytes).digest("hex");
    const compressed = bytes.byteLength >= BLOB_RAW_UNDER;
    const data = compressed
      ? zstdCompressSync(bytes, { params: { [zlibConstants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } })
      : bytes;
    this.#db
      .query(
        `INSERT OR IGNORE INTO history_blobs (hash, size, compressed, data)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .run(hash, bytes.byteLength, compressed, data);
    return hash;
  }

  #loadBlob(hash: string): Uint8Array | null {
    const row = this.#db
      .query("SELECT size, compressed, data FROM history_blobs WHERE hash = ?1")
      .get(hash) as { size: number; compressed: number; data: Uint8Array } | null;
    if (row === null) return null;
    const bytes = row.compressed === 0 ? row.data : zstdDecompressSync(row.data);
    return bytes.byteLength === row.size ? bytes : null;
  }

  #collectGarbage(): void {
    this.#db.run(`DELETE FROM history_blobs
                   WHERE hash NOT IN (
                     SELECT blocks_hash FROM history_messages
                     UNION SELECT blocks_hash FROM history_alternatives
                   )`);
  }
}

function imagesColumn(images: StoredImageRef[] | undefined): string | null {
  return images === undefined || images.length === 0 ? null : JSON.stringify(images);
}

function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function addAttemptColumns(db: Database): void {
  for (const table of ["history_messages", "history_alternatives"]) {
    const columns = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((column) => column.name === "attempt")) db.run(`ALTER TABLE ${table} ADD COLUMN attempt TEXT`);
  }
}

function addNotesColumn(db: Database): void {
  const columns = db.query("PRAGMA table_info(history_messages)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "notes")) db.run("ALTER TABLE history_messages ADD COLUMN notes TEXT");
}

function addHandoverColumns(db: Database): void {
  for (const table of ["history_segments", "history_thread_forks"]) {
    const columns = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((column) => column.name === "handover")) db.run(`ALTER TABLE ${table} ADD COLUMN handover TEXT`);
  }
}

function dropRowCounts(db: Database): void {
  for (const table of ["history_segments", "history_thread_forks"]) {
    const columns = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (columns.some((column) => column.name === "message_count")) db.run(`ALTER TABLE ${table} DROP COLUMN message_count`);
  }
}

function displayKind(message: Pick<Message, "role" | "content_blocks">): number {
  if (
    message.role === "user" &&
    message.content_blocks.length > 0 &&
    message.content_blocks.every((block) => block.type === "tool_result")
  ) {
    return DISPLAY_TOOL_RESULT;
  }
  if (message.role !== "assistant") return DISPLAY_OTHER;
  return message.content_blocks.some((block) => block.type === "tool_use")
    ? DISPLAY_TOOL_ASSISTANT
    : DISPLAY_ASSISTANT;
}

type DisplayState = "none" | "after_tool_assistant" | "after_tool_result";

function reindexDisplayMetadata(db: Database, character: string, startSegment: number): void {
  const previous = db
    .query(
      `SELECT m.display_kind, m.display_seq
       FROM history_messages m
       JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
       WHERE m.character = ?1 AND s.idx < ?2
       ORDER BY s.idx DESC, m.ordinal DESC LIMIT 1`,
    )
    .get(character, startSegment) as { display_kind: number; display_seq: number | null } | null;
  const maximum = db
    .query(
      `SELECT MAX(m.display_seq) AS seq
       FROM history_messages m
       JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
       WHERE m.character = ?1 AND s.idx < ?2`,
    )
    .get(character, startSegment) as { seq: number | null };
  let sequence = maximum.seq ?? -1;
  let state = displayStateAfter(previous);
  const rows = db
    .query(
      `SELECT m.id, m.display_kind
       FROM history_messages m
       JOIN history_segments s ON s.character = m.character AND s.idx = m.segment
       WHERE m.character = ?1 AND s.idx >= ?2
       ORDER BY s.idx, m.ordinal`,
    )
    .all(character, startSegment) as { id: number; display_kind: number }[];
  const update = db.query("UPDATE history_messages SET display_seq = ?2 WHERE id = ?1");

  for (const row of rows) {
    let displaySequence: number | null;
    if (row.display_kind === DISPLAY_TOOL_RESULT) {
      displaySequence = state === "after_tool_assistant" ? sequence : null;
      state = displaySequence === null ? "none" : "after_tool_result";
    } else if (row.display_kind === DISPLAY_TOOL_ASSISTANT) {
      if (state === "none") sequence += 1;
      displaySequence = sequence;
      state = "after_tool_assistant";
    } else if (row.display_kind === DISPLAY_ASSISTANT && state !== "none") {
      displaySequence = sequence;
      state = "none";
    } else {
      sequence += 1;
      displaySequence = sequence;
      state = "none";
    }
    update.run(row.id, displaySequence);
  }
}

function displayStateAfter(
  row: { display_kind: number; display_seq: number | null } | null,
): DisplayState {
  if (row?.display_seq === null || row === null) return "none";
  if (row.display_kind === DISPLAY_TOOL_ASSISTANT) return "after_tool_assistant";
  if (row.display_kind === DISPLAY_TOOL_RESULT) return "after_tool_result";
  return "none";
}

class MissingBody extends Error {
  constructor(hash: string) {
    super(`history blob ${hash} is missing`);
    this.name = "MissingBody";
  }
}

class PendingCompaction extends Error {
  constructor(character: string) {
    super(`history compaction is already pending for ${character}`);
    this.name = "PendingCompaction";
  }
}

class PendingCompactionConflict extends Error {
  constructor(character: string) {
    super(`cannot recover the pending history compaction for ${character}: active history changed`);
    this.name = "PendingCompactionConflict";
  }
}
