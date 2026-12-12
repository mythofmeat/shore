import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";

import { archiveKey, characterDataDir, CHAT_LOGS_FILE, chatLogsPath, MAIN_THREAD } from "../config/dirs.ts";
import { CharacterHistoryReader, type CharacterHistoryRef } from "../engine/character_history.ts";
import { replyOf } from "../engine/marks.ts";
import { mergeToolLoopMessages, toolLoopGroups } from "../engine/merge.ts";
import { deriveContentFromBlocks, isToolResultOnly, MessageStore } from "../engine/message_store.ts";
import { sealedThreads } from "../engine/sealed_list.ts";
import { homeThread, isAutonomousNote, isWakeOpener, readThreadsIndex, threadsTheCharacterSees, wakesThread, type ThreadsIndex } from "../engine/threads.ts";
import { pictureText } from "../engine/embeds.ts";
import type { ContentBlock, Message } from "../engine/types.ts";
import { ledgerFor } from "../ledger/record.ts";
import { hostZone, naiveInZone } from "../ledger/zoned.ts";
import { conversationMark, conversationOf } from "../storage/conversations.ts";
import { unpack, withStorage } from "../storage/store.ts";
import { characterTexts, type Texts } from "../texts/texts.ts";
import { KeyedMutex } from "../util/keyed_mutex.ts";
import { letOthersRun } from "../util/let_others_run.ts";
import { required } from "../util/required.ts";

export const HISTORY_INDEX_FILE = CHAT_LOGS_FILE;
const SCHEMA_VERSION = "12";
const READABLE = 0o644;

const PICTURE_TEXTS = ["picture", "embed_sent", "embed_not_sent"];

function wordingsDigest(texts: Texts): string {
  return createHash("sha256").update(JSON.stringify(PICTURE_TEXTS.map((name) => texts.wording(name)))).digest("hex");
}

const SCHEMA = `
CREATE TABLE metadata (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE sources (
  thread  TEXT PRIMARY KEY,
  archive TEXT NOT NULL,
  parts   TEXT NOT NULL,
  live    TEXT NOT NULL
);
CREATE TABLE entries (
  id           INTEGER PRIMARY KEY,
  thread       TEXT    NOT NULL,
  conversation INTEGER,
  at           TEXT    NOT NULL,
  instant      INTEGER NOT NULL,
  kind         TEXT    NOT NULL,
  message_id   TEXT    NOT NULL,
  speaker      TEXT,
  wake         INTEGER NOT NULL,
  model        TEXT,
  text         TEXT,
  tool         TEXT,
  input        TEXT,
  result       TEXT,
  failed       INTEGER,
  call         TEXT,
  key          TEXT,
  answers_thread     TEXT,
  answers_message_id TEXT
);
CREATE INDEX entries_thread ON entries (thread, conversation);
CREATE INDEX entries_instant ON entries (instant);
CREATE INDEX entries_kind ON entries (kind, thread, instant);
CREATE INDEX entries_key ON entries (thread, key) WHERE key IS NOT NULL;
CREATE INDEX entries_call ON entries (thread, call) WHERE call IS NOT NULL;
CREATE VIRTUAL TABLE messages_fts USING fts5(
  text, content = 'entries', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER entries_said_added AFTER INSERT ON entries WHEN new.kind = 'message' BEGIN
  INSERT INTO messages_fts (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER entries_said_removed AFTER DELETE ON entries WHEN old.kind = 'message' BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TABLE thread_list (
  id         TEXT PRIMARY KEY,
  label      TEXT,
  purpose    TEXT,
  pins       TEXT NOT NULL,
  tags       TEXT NOT NULL,
  kind       TEXT,
  locked     INTEGER NOT NULL,
  created_at TEXT,
  created_by TEXT
);
CREATE TABLE sealed (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  unseal_at  TEXT,
  created_at TEXT
);
CREATE TABLE conversations (
  thread     TEXT    NOT NULL,
  number     INTEGER NOT NULL,
  label      TEXT,
  note       TEXT,
  started_at TEXT,
  ended_at   TEXT,
  turns      INTEGER NOT NULL,
  PRIMARY KEY (thread, number)
);
CREATE TABLE usage (
  id                 INTEGER PRIMARY KEY,
  at                 TEXT,
  model              TEXT    NOT NULL,
  provider           TEXT    NOT NULL,
  kind               TEXT    NOT NULL,
  input_tokens       INTEGER NOT NULL,
  output_tokens      INTEGER NOT NULL,
  cache_read_tokens  INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost               REAL,
  seconds            REAL    NOT NULL,
  wake_trigger       TEXT,
  effort             TEXT,
  attempt            TEXT
);
CREATE INDEX usage_attempt ON usage (attempt) WHERE attempt IS NOT NULL;
CREATE TABLE attempt_list (
  entry        INTEGER NOT NULL,
  thread       TEXT    NOT NULL,
  conversation INTEGER,
  message_id   TEXT    NOT NULL,
  attempt      TEXT    NOT NULL,
  position     INTEGER NOT NULL,
  shown        INTEGER NOT NULL,
  at           TEXT,
  model        TEXT,
  failed       INTEGER NOT NULL,
  text         TEXT    NOT NULL
);
CREATE INDEX attempt_list_entry ON attempt_list (entry);
CREATE INDEX attempt_list_attempt ON attempt_list (thread, attempt);
CREATE TRIGGER entries_attempts_removed AFTER DELETE ON entries WHEN old.key IS NOT NULL BEGIN
  DELETE FROM attempt_list WHERE entry = old.id;
END;
CREATE TABLE asks (
  thread   TEXT NOT NULL,
  attempt  TEXT NOT NULL,
  asked    TEXT,
  replaces TEXT
);
CREATE INDEX asks_attempt ON asks (thread, attempt);
CREATE INDEX asks_replaces ON asks (thread, replaces) WHERE replaces IS NOT NULL;
CREATE TABLE mark_list (
  thread  TEXT    NOT NULL,
  id      INTEGER PRIMARY KEY,
  at      TEXT,
  attempt TEXT    NOT NULL,
  kind    TEXT    NOT NULL,
  phrase  TEXT,
  reason  TEXT,
  tags    TEXT    NOT NULL
);
CREATE TABLE wake_events (
  id     INTEGER PRIMARY KEY,
  at     TEXT,
  kind   TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE VIEW messages AS
  SELECT id, thread, conversation, at, speaker, wake, model, text, message_id, answers_thread, answers_message_id FROM entries WHERE kind = 'message';
CREATE VIEW thinking AS
  SELECT id, thread, conversation, at, wake, model, text, message_id FROM entries WHERE kind = 'thinking';
CREATE VIEW tool_calls AS
  SELECT id, thread, conversation, at, wake, model, tool, input, result, failed, message_id FROM entries WHERE kind = 'tool_call';
CREATE VIEW wakes AS
  SELECT id, thread, conversation, at, text FROM entries WHERE kind = 'wake';
CREATE VIEW record AS
  SELECT id, thread, conversation, at, kind, speaker, wake, model, text, tool, input, result, failed, message_id
  FROM entries ORDER BY instant, id;
CREATE VIEW threads AS
  SELECT t.id, t.label, t.purpose, t.pins, t.tags, t.kind, t.locked, t.created_at, t.created_by,
    (SELECT max(e.at) FROM entries e WHERE e.kind = 'message' AND e.thread = t.id AND e.speaker = 'user') AS last_user_message_at,
    (SELECT max(e.at) FROM entries e WHERE e.kind = 'message' AND e.thread = t.id) AS last_message_at
  FROM thread_list t ORDER BY t.rowid;
CREATE VIEW attempts AS
  SELECT a.thread, a.conversation, a.message_id, a.attempt, a.position, a.shown, a.at, a.model,
    (SELECT u.effort FROM usage u WHERE u.attempt = a.attempt ORDER BY u.id LIMIT 1) AS effort,
    (SELECT q.asked FROM asks q WHERE q.thread = a.thread AND q.attempt = a.attempt) AS asked,
    EXISTS (SELECT 1 FROM asks q WHERE q.thread = a.thread AND q.replaces = a.attempt) AS regenerated,
    a.failed, a.text
  FROM attempt_list a
  WHERE a.entry = (SELECT max(b.entry) FROM attempt_list b WHERE b.thread = a.thread AND b.attempt = a.attempt)
  ORDER BY a.entry, a.position;
CREATE VIEW marks AS
  SELECT m.id, m.at, m.thread, a.message_id, m.attempt, a.position, a.shown, m.kind, m.phrase, m.reason, m.tags,
    a.asked, a.regenerated, a.model, a.effort, a.failed, a.text
  FROM mark_list m JOIN attempts a ON a.thread = m.thread AND a.attempt = m.attempt
  ORDER BY m.id;
`;

const ADD_ENTRY = `INSERT INTO entries (thread, conversation, at, instant, kind, message_id, speaker, wake, model, text, tool, input, call, key, answers_thread, answers_message_id)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`;

const ADD_ATTEMPT = `INSERT INTO attempt_list (entry, thread, conversation, message_id, attempt, position, shown, at, model, failed, text)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`;

const NEW_CALLS = `SELECT id, ts, model, provider, call_type, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_cost,
  total_ms / 1000.0, wake_trigger, reasoning_effort, attempt FROM calls WHERE character = ?1 AND id > ?2 ORDER BY id`;

const ASKS = "SELECT thread, attempt, asked, replaces FROM reply_attempts WHERE character = ?1 ORDER BY rowid";

const MARKS = "SELECT thread, id, updated_at, attempt, kind, phrase, reason, tags FROM reply_marks WHERE character = ?1 ORDER BY id";

type Speaker = "user" | "character" | "system";

export function historyIndexPath(cacheDir: string, character: string): string {
  return chatLogsPath(cacheDir, character);
}

const indexLocks = new KeyedMutex();

export async function withHistoryIndexLock<T>(path: string, run: () => Promise<T>): Promise<T> {
  return await indexLocks.withKey(path, run);
}

function threadOf(character: string, key: string): string {
  return key === character ? MAIN_THREAD : key.slice(character.length + 1);
}

function speakerOf(role: Message["role"]): Speaker {
  return role === "user" ? "user" : role === "assistant" ? "character" : "system";
}

const ATTACHMENT_STAMP = /^\d{8}_\d{6}_/;

interface Shown {
  label: string;
  path: string;
  file?: string;
}

function shownPictures(message: Message, texts: Texts): Shown[] {
  if (message.role !== "user" || isToolResultOnly(message)) return [];
  return message.images.flatMap((image): Shown[] => {
    if (image.embed !== undefined) return [];
    const name = image.name ?? basename(image.path).replace(ATTACHMENT_STAMP, "");
    if (image.file === true) return [{ label: texts.always("attachment", { name }), path: image.path, file: name }];
    const label = texts.render("picture", { path: name });
    return label === undefined ? [] : [{ label, path: image.path }];
  });
}

function indexed(message: Message, texts: Texts): { text: string; pictures: Shown[] } {
  const shown = shownPictures(message, texts);
  const text = pictureText(deriveContentFromBlocks(message.content_blocks, false), message.images,
    ({ name, video, sent }) => texts.render(sent ? "embed_sent" : "embed_not_sent", { name, video: video ? "yes" : undefined }) ?? "");
  return {
    text: [...shown.map((picture) => picture.label), ...(text === "" ? [] : [text])].join("\n"),
    pictures: shown,
  };
}

function withPictureFiles(text: string, pictures: readonly Shown[], texts: Texts): string {
  const lines = text.split("\n");
  for (const [line, { path, file }] of pictures.entries()) {
    const label = !existsSync(path) ? undefined : file === undefined ? texts.render("picture", { path }) : texts.always("attachment", { name: file, path });
    if (label !== undefined) lines[line] = label;
  }
  return lines.join("\n");
}

export function messageText(message: Message, texts: Texts): string {
  const { text, pictures } = indexed(message, texts);
  return withPictureFiles(text, pictures, texts);
}

export function localTime(stamp: string | null | undefined, zone: string): string | null {
  const instant = Date.parse(stamp ?? "");
  return Number.isNaN(instant) ? null : new Date(naiveInZone(instant, zone)).toISOString().replace("T", " ").slice(0, 19);
}

interface Row {
  kind: string;
  text: string | null;
  tool: string | null;
  input: string | null;
  call: string | null;
}

interface IndexedAttempt {
  attempt: string;
  position: number;
  shown: boolean;
  at: string;
  model: string | null;
  failed: boolean;
  text: string;
}

interface Piece {
  message: Message;
  rows: Row[];
  attempts: IndexedAttempt[];
  key: string;
}

function row(kind: string, text: string | null, tool: string | null = null, input: string | null = null, call: string | null = null): Row {
  return { kind, text, tool, input, call };
}

function rowsOf(message: Message, texts: Texts): Row[] {
  const said = messageText(message, texts);
  if (isAutonomousNote(message)) return said === "" ? [] : [row(isWakeOpener(message) ? "wake" : "note", said)];
  const rows: Row[] = [];
  let placed = said === "";
  for (const block of message.content_blocks) {
    if (block.type === "thinking" && block.thinking.trim() !== "") rows.push(row("thinking", block.thinking));
    if (block.type === "tool_use") rows.push(row("tool_call", null, block.name, JSON.stringify(block.input), block.id));
    if (block.type === "text" && !placed) {
      rows.push(row("message", said));
      placed = true;
    }
  }
  return placed ? rows : [row("message", said), ...rows];
}

function pieceOf(message: Message, rows: Row[], attempts: IndexedAttempt[]): Piece {
  const told = [message.msg_id, message.timestamp, message.role, message.origin, message.model, rows, attempts, message.responds_to?.msg_id];
  return { message, rows, attempts, key: createHash("sha256").update(JSON.stringify(told)).digest("base64url") };
}

function attemptsOf(reply: Message): IndexedAttempt[] {
  const alternatives = reply.alternatives ?? [];
  return replyOf(reply).attempts.flatMap((each) => {
    if (each.attempt === undefined) return [];
    const written = alternatives[each.index] ?? reply;
    return [{ attempt: each.attempt, position: each.index + 1, shown: each.shown, at: written.timestamp, model: written.model ?? null, failed: written.failed !== undefined, text: each.text }];
  });
}

function piecesOf(messages: readonly Message[], texts: Texts): Piece[] {
  const rows = new Map(messages.map((message) => [message, rowsOf(message, texts)]));
  const attempts = new Map<Message | undefined, IndexedAttempt[]>();
  for (const group of toolLoopGroups(messages)) {
    const holder = group.findLast((member) => required(rows.get(member)).length > 0);
    attempts.set(holder, attemptsOf(required(mergeToolLoopMessages(group)[0])));
  }
  return messages.map((message) => pieceOf(message, required(rows.get(message)), attempts.get(message) ?? []));
}

function resultsOf(message: Message): Extract<ContentBlock, { type: "tool_result" }>[] {
  return message.content_blocks.flatMap((block) => block.type === "tool_result" ? [block] : []);
}

class ThreadWriter {
  readonly calls = new Map<string, number>();
  readonly #db: Database;
  readonly #thread: string;
  readonly #zone: string;
  #at = "";
  #instant = 0;

  constructor(db: Database, thread: string, zone: string) {
    this.#db = db;
    this.#thread = thread;
    this.#zone = zone;
  }

  write({ message, rows, attempts, key }: Piece, conversation: number | null): void {
    const instant = Date.parse(message.timestamp);
    if (!Number.isNaN(instant)) {
      this.#instant = instant;
      this.#at = localTime(message.timestamp, this.#zone) ?? this.#at;
    }
    for (const block of resultsOf(message)) {
      const id = this.calls.get(block.tool_use_id);
      if (id !== undefined) {
        this.#db.query("UPDATE entries SET result = ?1, failed = ?2 WHERE id = ?3").run(deriveContentFromBlocks([block], true), block.is_error === true ? 1 : 0, id);
      }
    }
    if (this.#db.query("SELECT 1 FROM entries WHERE thread = ?1 AND key = ?2 AND conversation IS NOT NULL").get(this.#thread, key) !== null) return;
    const speaker = isAutonomousNote(message) ? null : speakerOf(message.role);
    const ids = rows.map((each, index) => {
      const id = Number(this.#db.query(ADD_ENTRY).run(this.#thread, conversation, this.#at, this.#instant, each.kind, message.msg_id, speaker,
        message.origin === "autonomous" ? 1 : 0, message.model ?? null, each.text, each.tool, each.input, each.call, index === 0 ? key : null,
        each.kind === "message" ? message.responds_to?.thread ?? null : null, each.kind === "message" ? message.responds_to?.msg_id ?? null : null).lastInsertRowid);
      if (each.call !== null) this.calls.set(each.call, id);
      return id;
    });
    for (const each of attempts) {
      this.#db.query(ADD_ATTEMPT).run(required(ids[0]), this.#thread, conversation, message.msg_id, each.attempt, each.position, each.shown ? 1 : 0,
        localTime(each.at, this.#zone), each.model, each.failed ? 1 : 0, each.text);
    }
  }
}

interface Source {
  thread: string;
  archive: string;
  parts: string;
  live: string;
}

function archivedKeys(db: Database, thread: string): Set<string> {
  return new Set((db.query("SELECT key FROM entries WHERE thread = ?1 AND conversation IS NOT NULL AND key IS NOT NULL").values(thread) as [string][])
    .map(([key]) => key));
}

async function takeInArchive(db: Database, reader: CharacterHistoryReader, thread: string, had: Source | undefined, zone: string, texts: Texts): Promise<string> {
  const key = archiveKey(reader.ref.character, thread);
  const segments = reader.segments(key).filter((segment) => segment.excluded !== true);
  const stamps = reader.segmentStamps(key);
  const before = JSON.parse(had?.parts ?? "{}") as Record<string, string>;
  const now: Record<string, string> = Object.fromEntries(segments.map((segment) => [String(segment.idx), stamps.get(segment.idx) ?? ""]));
  for (const [idx, stamp] of Object.entries(before)) {
    if (now[idx] !== stamp) db.query("DELETE FROM entries WHERE thread = ?1 AND conversation = ?2").run(thread, Number(idx));
  }
  db.query("DELETE FROM conversations WHERE thread = ?1").run(thread);
  for (const segment of segments) {
    db.query("INSERT INTO conversations (thread, number, label, note, started_at, ended_at, turns) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .run(thread, segment.idx, segment.label ?? null, segment.note ?? null, localTime(segment.first_message_at, zone), localTime(segment.last_message_at, zone), segment.turn_count);
    if (before[String(segment.idx)] === now[String(segment.idx)]) continue;
    const writer = new ThreadWriter(db, thread, zone);
    for (const piece of piecesOf(await reader.readSegment(key, segment.idx), texts)) {
      await letOthersRun();
      writer.write(piece, segment.idx);
    }
  }
  return JSON.stringify(now);
}

async function takeInLive(db: Database, pieces: readonly Piece[], thread: string, zone: string): Promise<void> {
  const archived = archivedKeys(db, thread);
  const current = pieces.filter((piece) => !archived.has(piece.key));
  const keyed = current.filter((piece) => piece.rows.length > 0);
  const kept = db.query("SELECT id, key FROM entries WHERE thread = ?1 AND conversation IS NULL AND key IS NOT NULL ORDER BY id").all(thread) as { id: number; key: string }[];
  let same = 0;
  while (same < kept.length && kept[same]?.key === keyed[same]?.key) same += 1;
  const changed = kept[same];
  if (changed !== undefined) db.query("DELETE FROM entries WHERE thread = ?1 AND conversation IS NULL AND id >= ?2").run(thread, changed.id);
  const writer = new ThreadWriter(db, thread, zone);
  for (const made of db.query("SELECT id, call FROM entries WHERE thread = ?1 AND call IS NOT NULL").all(thread) as { id: number; call: string }[]) {
    writer.calls.set(made.call, made.id);
  }
  const last = same === 0 ? -1 : current.indexOf(keyed[same - 1] as Piece);
  for (const piece of current.slice(last + 1)) {
    await letOthersRun();
    writer.write(piece, null);
  }
}

async function takeInThread(db: Database, reader: CharacterHistoryReader, thread: string, had: Source | undefined, listed: boolean, zone: string): Promise<boolean> {
  const { character, dbPath } = reader.ref;
  const conversation = conversationOf(dirname(dbPath), character, thread);
  const mark = conversationMark(conversation);
  if (!listed && mark === undefined) return forgetThread(db, thread);
  const archive = reader.archiveDigest(archiveKey(character, thread));
  const live = JSON.stringify(mark ?? null);
  if (had?.archive === archive && had.live === live) return false;
  const texts = characterTexts(character);
  const pieces = piecesOf((await MessageStore.load(conversation)).messages(), texts);
  db.run("BEGIN");
  try {
    const parts = had?.archive === archive ? had.parts : await takeInArchive(db, reader, thread, had, zone, texts);
    await takeInLive(db, pieces, thread, zone);
    db.query("INSERT OR REPLACE INTO sources (thread, archive, parts, live) VALUES (?1, ?2, ?3, ?4)").run(thread, archive, parts, live);
    db.run("COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
  return true;
}

function forgetThread(db: Database, thread: string): boolean {
  const known = db.query("SELECT 1 FROM sources WHERE thread = ?1").get(thread) !== null;
  if (!known) return false;
  db.transaction(() => {
    db.query("DELETE FROM entries WHERE thread = ?1").run(thread);
    db.query("DELETE FROM conversations WHERE thread = ?1").run(thread);
    db.query("DELETE FROM sources WHERE thread = ?1").run(thread);
  })();
  return true;
}

function metadata(db: Database, key: string): string | undefined {
  return (db.query("SELECT value FROM metadata WHERE key = ?1").get(key) as { value: string } | null)?.value;
}

function setMetadata(db: Database, key: string, value: string): void {
  db.query("INSERT OR REPLACE INTO metadata (key, value) VALUES (?1, ?2)").run(key, value);
}

function listThreads(db: Database, index: ThreadsIndex | undefined, sealed: ReturnType<typeof sealedThreads>, zone: string): boolean {
  const home = index === undefined ? undefined : homeThread(index);
  const seen = index === undefined ? [] : threadsTheCharacterSees(index.threads);
  const rows = index === undefined ? [] : [...seen.filter((record) => record.id === home), ...seen.filter((record) => record.id !== home)].map((record) => [
    record.id, record.label ?? null, record.purpose ?? null, JSON.stringify(record.pins ?? []), JSON.stringify(record.tags ?? []),
    record.id === home ? "home" : record.id === wakesThread(index) ? "wakes" : record.feed === true ? "scheduled" : null,
    record.locked === true ? 1 : 0, localTime(record.created_at, zone), record.created_by ?? null,
  ]);
  const seals = sealed.map((thread) => [thread.id, thread.label, localTime(thread.unseal_at, zone), localTime(thread.created_at, zone)]);
  const listed = JSON.stringify([rows, seals]);
  if (metadata(db, "threads") === listed) return false;
  db.transaction(() => {
    db.run("DELETE FROM thread_list");
    for (const each of rows) db.query("INSERT INTO thread_list VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)").run(...each);
    db.run("DELETE FROM sealed");
    for (const each of seals) db.query("INSERT INTO sealed VALUES (?1, ?2, ?3, ?4)").run(...each);
    setMetadata(db, "threads", listed);
  })();
  return true;
}

function addUsage(db: Database, ref: CharacterHistoryRef, zone: string): boolean {
  const last = (db.query("SELECT coalesce(max(id), 0) AS id FROM usage").get() as { id: number }).id;
  const calls = (ledgerFor(ref.dbPath)?.database.query(NEW_CALLS).values(ref.character, last) ?? []) as [number, string, ...(string | number | null)[]][];
  if (calls.length === 0) return false;
  db.transaction(() => {
    for (const [id, at, ...rest] of calls) db.query("INSERT INTO usage VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)").run(id, localTime(at, zone), ...rest);
  })();
  return true;
}

type Value = string | number | null;

function mirror(db: Database, table: string, columns: readonly string[], rows: readonly Value[][]): boolean {
  const listed = createHash("sha256").update(JSON.stringify(rows)).digest("base64url");
  if (metadata(db, table) === listed) return false;
  db.transaction(() => {
    db.run(`DELETE FROM ${table}`);
    const insert = db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_column, index) => `?${String(index + 1)}`).join(", ")})`);
    for (const values of rows) insert.run(...values);
    setMetadata(db, table, listed);
  })();
  return true;
}

function addMarks(db: Database, data: string, character: string, hidden: ReadonlySet<string>, zone: string): boolean {
  const [asks, marks] = withStorage(data, (store) => [ASKS, MARKS].map((sql) => store.query(sql).values(character) as Value[][]));
  const seen = (rows: Value[][] | undefined): Value[][] => (rows ?? []).filter(([thread]) => !hidden.has(String(thread)));
  const asked = mirror(db, "asks", ["thread", "attempt", "asked", "replaces"], seen(asks));
  const marked = mirror(db, "mark_list", ["thread", "id", "at", "attempt", "kind", "phrase", "reason", "tags"],
    seen(marks).map(([thread, id, at, ...rest]) => [thread ?? null, id ?? null, localTime(String(at), zone), ...rest]));
  return asked || marked;
}

interface WakeEventRow {
  id: number;
  timestamp: string;
  content: Uint8Array;
}

function syncWakeEvents(db: Database, ref: CharacterHistoryRef, zone: string): boolean {
  const data = dirname(ref.dbPath);
  const last = (db.query("SELECT coalesce(max(id), 0) AS id FROM wake_events").get() as { id: number }).id;
  const [kept, events] = withStorage(data, (store) => [
    store.query("SELECT id FROM events WHERE character = ?1 AND kind = 'wake'").values(ref.character).map(([id]) => id),
    store.query("SELECT id, timestamp, content FROM events WHERE character = ?1 AND kind = 'wake' AND id > ?2 ORDER BY id").all(ref.character, last) as WakeEventRow[],
  ] as const);
  return db.transaction(() => {
    const gone = db.query("DELETE FROM wake_events WHERE id NOT IN (SELECT value FROM json_each(?1))").run(JSON.stringify(kept)).changes;
    for (const event of events) {
      let parsed: { kind?: unknown; detail?: unknown };
      try {
        parsed = JSON.parse(unpack(event.content)) as typeof parsed;
      } catch {
        continue;
      }
      if (typeof parsed.kind !== "string" || typeof parsed.detail !== "string") continue;
      db.query("INSERT INTO wake_events VALUES (?1, ?2, ?3, ?4)").run(event.id, localTime(event.timestamp, zone), parsed.kind, parsed.detail);
    }
    return gone > 0 || events.length > 0;
  })();
}

function builtVersion(path: string): string | undefined {
  try {
    const db = new Database(path, { readonly: true });
    try {
      return metadata(db, "version");
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

function openIndex(path: string, version: string): Database {
  if (builtVersion(path) !== version) {
    mkdirSync(dirname(path), { recursive: true });
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    const fresh = new Database(path, { create: true, readwrite: true });
    try {
      fresh.run(SCHEMA);
      setMetadata(fresh, "version", version);
    } finally {
      fresh.close();
    }
  }
  chmodSync(path, READABLE);
  const db = new Database(path, { readwrite: true });
  db.run("PRAGMA secure_delete = FAST");
  return db;
}

export function scrubHistoryIndex(path: string): void {
  if (!existsSync(path)) return;
  const db = new Database(path, { readwrite: true });
  try {
    db.run("INSERT INTO messages_fts (messages_fts) VALUES ('optimize')");
    db.run("VACUUM");
  } finally {
    db.close();
  }
}

export interface RefreshOptions {
  zone?: string;
}

export async function refreshHistoryIndex(ref: CharacterHistoryRef, path: string, options: RefreshOptions = {}): Promise<boolean> {
  const zone = options.zone ?? hostZone();
  const db = openIndex(path, [SCHEMA_VERSION, zone, wordingsDigest(characterTexts(ref.character))].join(":"));
  try {
    const reader = await CharacterHistoryReader.load(ref);
    try {
      const data = dirname(ref.dbPath);
      const index = await readThreadsIndex(data, ref.character);
      const sealed = sealedThreads(characterDataDir(data, ref.character));
      const hidden = new Set(sealed.map((thread) => thread.id));
      const had = new Map((db.query("SELECT thread, archive, parts, live FROM sources").all() as Source[]).map((source) => [source.thread, source]));
      const archived = reader.archiveKeys().map((key) => threadOf(ref.character, key));
      const held = index?.threads.map((record) => record.id) ?? [MAIN_THREAD];
      const listed = new Set([...archived, ...held]);
      let changed = listThreads(db, index, sealed, zone);
      let failure: unknown;
      for (const thread of new Set([...listed, ...had.keys()])) {
        try {
          changed = (hidden.has(thread) ? forgetThread(db, thread) : await takeInThread(db, reader, thread, had.get(thread), listed.has(thread), zone)) || changed;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      changed = addUsage(db, ref, zone) || changed;
      changed = addMarks(db, data, ref.character, hidden, zone) || changed;
      return syncWakeEvents(db, ref, zone) || changed;
    } finally {
      reader.close();
    }
  } finally {
    db.close();
  }
}

export function indexedMessages(path: string): number {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query("SELECT count(*) AS messages FROM entries WHERE kind = 'message'").get() as { messages: number }).messages;
  } finally {
    db.close();
  }
}
