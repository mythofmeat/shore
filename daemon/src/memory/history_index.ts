import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { characterCacheDir } from "../config/dirs.ts";
import { CharacterHistoryReader, type CharacterHistoryRef } from "../engine/character_history.ts";
import { deriveContentFromBlocks, isToolResultOnly } from "../engine/message_store.ts";
import { isAutonomousNote } from "../engine/threads.ts";
import { pictureText } from "../engine/embeds.ts";
import type { Message } from "../engine/types.ts";
import { characterTexts, type Texts } from "../texts/texts.ts";
import { letOthersRun } from "../util/let_others_run.ts";
import { versionOf } from "../engine/versions.ts";

export const HISTORY_INDEX_FILE = "chat_logs.db";
const LEGACY_INDEX_FILE = "history_search.db";
const SCHEMA_VERSION = "7";

const PICTURE_TEXTS = ["picture", "embed_sent", "embed_not_sent"];

function wordingsDigest(texts: Texts): string {
  return createHash("sha256").update(JSON.stringify(PICTURE_TEXTS.map((name) => texts.wording(name)))).digest("hex");
}

const SCHEMA = `
CREATE TABLE metadata (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE messages (
  id        INTEGER PRIMARY KEY,
  msg_id    TEXT    NOT NULL,
  thread    TEXT    NOT NULL,
  seq       INTEGER NOT NULL,
  run       INTEGER NOT NULL,
  ts        INTEGER NOT NULL,
  speaker   TEXT    NOT NULL,
  wake      INTEGER NOT NULL,
  model     TEXT,
  also_in   TEXT,
  copy_of   INTEGER,
  key       TEXT    NOT NULL,
  live      INTEGER NOT NULL DEFAULT 0,
  pictures  TEXT,
  text      TEXT    NOT NULL
);
CREATE INDEX messages_ts ON messages (ts);
CREATE INDEX messages_thread_seq ON messages (thread, seq);
CREATE INDEX messages_msg_id ON messages (msg_id);
CREATE VIRTUAL TABLE messages_fts USING fts5(
  text, content = 'messages', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2'
);
`;

export type Speaker = "user" | "character" | "system";

export interface ChatLogMessage {
  id: number;
  msg_id: string;
  thread: string;
  seq: number;
  run: number;
  ts: number;
  speaker: Speaker;
  wake: number;
  model: string | null;
  also_in: string | null;
  copy_of: number | null;
  key: string;
  live: number;
  pictures: string | null;
  text: string;
}

export interface ChatLogHit extends ChatLogMessage {
  snippet: string | null;
}

export type ChatLogMatch = "words" | "substring";
export type ChatLogSort = "best" | "oldest" | "newest";

export interface ChatLogFilter {
  start?: number;
  end?: number;
  speaker?: Speaker;
  thread?: string;
}

export function historyIndexPath(cacheDir: string, character: string): string {
  return join(characterCacheDir(cacheDir, character), HISTORY_INDEX_FILE);
}

const indexLocks = new Map<string, Promise<void>>();

export async function withHistoryIndexLock<T>(path: string, run: () => Promise<T>): Promise<T> {
  const prior = indexLocks.get(path);
  const started = prior === undefined ? run() : prior.then(run);
  const settled = started.then(
    () => undefined,
    () => undefined,
  );
  indexLocks.set(path, settled);
  try {
    return await started;
  } finally {
    if (indexLocks.get(path) === settled) indexLocks.delete(path);
  }
}

interface Item {
  msgId: string;
  thread: string;
  seq: number;
  run: number;
  ts: number;
  speaker: Speaker;
  wake: boolean;
  model: string | null;
  pictures: string | null;
  text: string;
  alsoIn: string[];
  copyOf: Item | undefined;
  key: string;
  id: number;
}

interface ThreadCursor {
  seq: number;
  run: number;
  ts: number;
  broken: boolean;
}

function threadOf(character: string, archiveKey: string): string {
  return archiveKey === character ? "main" : archiveKey.slice(character.length + 1);
}

function speakerOf(role: Message["role"]): Speaker {
  return role === "user" ? "user" : role === "assistant" ? "character" : "system";
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const ATTACHMENT_STAMP = /^\d{8}_\d{6}_/;

function shownPictures(message: Message, texts: Texts): { label: string; path: string }[] {
  if (message.role !== "user" || isToolResultOnly(message)) return [];
  return message.images.flatMap((image) => {
    const label = image.embed === undefined ? texts.render("picture", { path: image.name ?? basename(image.path).replace(ATTACHMENT_STAMP, "") }) : undefined;
    return label === undefined ? [] : [{ label, path: image.path }];
  });
}

function indexed(message: Message, texts: Texts): { text: string; pictures: string | null } {
  const shown = shownPictures(message, texts);
  const text = pictureText(deriveContentFromBlocks(message.content_blocks, false), message.images,
    ({ name, video, sent }) => texts.render(sent ? "embed_sent" : "embed_not_sent", { name, video: video ? "yes" : undefined }) ?? "");
  return {
    text: [...shown.map((picture) => picture.label), ...(text === "" ? [] : [text])].join("\n"),
    pictures: shown.length === 0 ? null : JSON.stringify(shown.map((picture) => picture.path)),
  };
}

function withPictureFiles(text: string, pictures: string | null, texts: Texts): string {
  if (pictures === null) return text;
  const lines = text.split("\n");
  for (const [line, path] of (JSON.parse(pictures) as string[]).entries()) {
    const label = path !== "" && existsSync(path) ? texts.render("picture", { path }) : undefined;
    if (label !== undefined) lines[line] = label;
  }
  return lines.join("\n");
}

export function messageText(message: Message, texts: Texts): string {
  const { text, pictures } = indexed(message, texts);
  return withPictureFiles(text, pictures, texts);
}

export function shownText(row: Pick<ChatLogMessage, "text" | "pictures">, texts: Texts): string {
  return withPictureFiles(row.text, row.pictures, texts);
}

function messageKey(message: Message, text: string): string {
  return versionOf(message) ?? `${message.msg_id}\0${createHash("sha256").update(text).digest("hex")}`;
}

async function readCorpus(ref: CharacterHistoryRef): Promise<Item[]> {
  const texts = characterTexts(ref.character);
  const reader = await CharacterHistoryReader.load(ref);
  try {
    const entries = reader.entries();
    const firstSeen = new Map<string, Item>();
    const seenInThread = new Set<string>();
    const cursors = new Map<string, ThreadCursor>();
    const items: Item[] = [];
    for (const entry of entries) {
      await letOthersRun();
      const thread = threadOf(ref.character, entry.archiveKey);
      const cursor = cursors.get(thread) ?? { seq: 0, run: 0, ts: 0, broken: false };
      cursors.set(thread, cursor);
      if (entry.excluded === true) {
        cursor.broken = true;
        continue;
      }
      for (const message of await reader.readSegment(entry.archiveKey, entry.idx)) {
        if (isAutonomousNote(message)) continue;
        const { text, pictures } = indexed(message, texts);
        if (text === "") continue;
        const key = messageKey(message, text);
        if (seenInThread.has(`${thread}\0${key}`)) continue;
        seenInThread.add(`${thread}\0${key}`);
        const original = firstSeen.get(key);
        if (original !== undefined) original.alsoIn.push(thread);
        if (cursor.broken) {
          cursor.run += 1;
          cursor.broken = false;
        }
        cursor.seq += 1;
        const parsed = Date.parse(message.timestamp);
        if (!Number.isNaN(parsed)) cursor.ts = parsed;
        const item: Item = {
          msgId: message.msg_id,
          thread,
          seq: cursor.seq,
          run: cursor.run,
          ts: cursor.ts,
          speaker: speakerOf(message.role),
          wake: message.origin === "autonomous",
          model: message.model ?? null,
          pictures,
          text,
          alsoIn: [],
          copyOf: original,
          key,
          id: 0,
        };
        if (original === undefined) firstSeen.set(key, item);
        items.push(item);
      }
    }
    return items;
  } finally {
    reader.close();
  }
}

async function sourceFingerprint(ref: CharacterHistoryRef): Promise<string> {
  const reader = await CharacterHistoryReader.load(ref);
  try {
    return `${SCHEMA_VERSION}:${wordingsDigest(characterTexts(ref.character))}:${reader.archiveDigest()}`;
  } finally {
    reader.close();
  }
}

async function readStableCorpus(ref: CharacterHistoryRef, initial: string): Promise<{ items: Item[]; fingerprint: string }> {
  let before = initial;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const items = await readCorpus(ref);
    const after = await sourceFingerprint(ref);
    if (after === before) return { items, fingerprint: after };
    before = after;
  }
  throw new Error("the chat history kept changing while the chat log index was being built");
}

function builtFingerprint(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const db = new Database(path, { readonly: true });
    try {
      return (db.query("SELECT value FROM metadata WHERE key = 'fingerprint'").get() as { value: string } | null)?.value;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

async function writeIndex(path: string, items: Item[], fingerprint: string): Promise<void> {
  items.sort((a, b) => a.ts - b.ts || compareKeys(a.thread, b.thread));
  items.forEach((item, i) => { item.id = i + 1; });
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${String(process.pid)}.${crypto.randomUUID()}.tmp`;
  try {
    const db = new Database(temp, { create: true, readwrite: true });
    try {
      db.run(SCHEMA);
      const put = db.query(
        `INSERT INTO messages (id, msg_id, thread, seq, run, ts, speaker, wake, model, also_in, copy_of, key, pictures, text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
      );
      const searchable = db.query("INSERT INTO messages_fts (rowid, text) VALUES (?1, ?2)");
      db.run("BEGIN");
      for (const item of items) {
        await letOthersRun();
        put.run(
          item.id, item.msgId, item.thread, item.seq, item.run, item.ts, item.speaker, item.wake ? 1 : 0,
          item.model, item.alsoIn.length === 0 ? null : JSON.stringify(item.alsoIn), item.copyOf?.id ?? null, item.key, item.pictures, item.text,
        );
        searchable.run(item.id, item.text);
      }
      const meta = db.query("INSERT INTO metadata (key, value) VALUES (?1, ?2)");
      meta.run("fingerprint", fingerprint);
      meta.run("messages", String(items.filter((item) => item.copyOf === undefined).length));
      db.run("COMMIT");
    } finally {
      db.close();
    }
    chmodSync(temp, 0o600);
    for (const suffix of ["-journal", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  if (basename(path) !== LEGACY_INDEX_FILE) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(join(dirname(path), `${LEGACY_INDEX_FILE}${suffix}`), { force: true });
  }
}

export async function refreshHistoryIndex(ref: CharacterHistoryRef, path: string, force = false): Promise<boolean> {
  const fingerprint = await sourceFingerprint(ref);
  if (!force && builtFingerprint(path) === fingerprint) return false;
  const { items, fingerprint: settled } = await readStableCorpus(ref, fingerprint);
  await writeIndex(path, items, settled);
  return true;
}

export interface LiveThread {
  thread: string;
  raw: string;
  messages: readonly Message[];
}

export function liveFingerprint(caller: string, threads: readonly LiveThread[], texts: Texts): string {
  const hash = createHash("sha256").update(SCHEMA_VERSION).update("\0").update(wordingsDigest(texts)).update("\0").update(caller);
  for (const thread of threads) hash.update(`\0${thread.thread}\0${String(thread.raw.length)}\0`).update(thread.raw);
  return hash.digest("hex");
}

export function refreshLiveRows(path: string, caller: string, threads: readonly LiveThread[], texts: Texts): boolean {
  const fingerprint = liveFingerprint(caller, threads, texts);
  chmodSync(path, 0o600);
  const db = new Database(path, { readwrite: true });
  try {
    const current = (db.query("SELECT value FROM metadata WHERE key = 'live'").get() as { value: string } | null)?.value;
    if (current === fingerprint) return false;
    db.transaction(() => {
      db.run("INSERT INTO messages_fts (messages_fts, rowid, text) SELECT 'delete', id, text FROM messages WHERE live = 1");
      db.run("DELETE FROM messages WHERE live = 1");
      const originals = new Map<string, number>();
      const seenInThread = new Set<string>();
      for (const row of db.query("SELECT id, thread, key, copy_of FROM messages").all() as { id: number; thread: string; key: string; copy_of: number | null }[]) {
        seenInThread.add(`${row.thread}\0${row.key}`);
        if (row.copy_of === null) originals.set(row.key, row.id);
      }
      const cursors = new Map((db.query("SELECT thread, MAX(seq) AS seq, MAX(run) AS run, MAX(ts) AS ts FROM messages GROUP BY thread").all() as { thread: string; seq: number; run: number; ts: number }[])
        .map((row) => [row.thread, { seq: row.seq, run: row.run, ts: row.ts }]));
      let id = (db.query("SELECT COALESCE(MAX(id), 0) AS id FROM messages").get() as { id: number }).id;
      const put = db.query(
        `INSERT INTO messages (id, msg_id, thread, seq, run, ts, speaker, wake, model, also_in, copy_of, key, live, pictures, text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11, 1, ?12, ?13)`,
      );
      for (const live of threads) {
        const cursor = cursors.get(live.thread) ?? { seq: 0, run: 0, ts: 0 };
        for (const message of live.messages) {
          if (isAutonomousNote(message)) continue;
          const { text, pictures } = indexed(message, texts);
          if (text === "") continue;
          const key = messageKey(message, text);
          if (seenInThread.has(`${live.thread}\0${key}`)) continue;
          seenInThread.add(`${live.thread}\0${key}`);
          const parsed = Date.parse(message.timestamp);
          if (!Number.isNaN(parsed)) cursor.ts = parsed;
          cursor.seq += 1;
          id += 1;
          const original = originals.get(key);
          if (original === undefined) originals.set(key, id);
          put.run(id, message.msg_id, live.thread, cursor.seq, cursor.run, cursor.ts, speakerOf(message.role),
            message.origin === "autonomous" ? 1 : 0, message.model ?? null, original ?? null, key, pictures, text);
        }
      }
      db.run("INSERT INTO messages_fts (rowid, text) SELECT id, text FROM messages WHERE live = 1");
      db.query("INSERT INTO metadata (key, value) VALUES ('live', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(fingerprint);
    })();
  } finally {
    db.close();
  }
  return true;
}

function filterSql(filter: ChatLogFilter, params: Record<string, string | number>): string[] {
  const where: string[] = [];
  if (filter.start !== undefined) {
    where.push("m.ts >= $start");
    params["$start"] = filter.start;
  }
  if (filter.end !== undefined) {
    where.push("m.ts <= $end");
    params["$end"] = filter.end;
  }
  if (filter.speaker !== undefined) {
    where.push("m.speaker = $speaker");
    params["$speaker"] = filter.speaker;
  }
  if (filter.thread !== undefined) {
    where.push("(m.thread = $thread OR EXISTS (SELECT 1 FROM json_each(m.also_in) WHERE value = $thread))");
    params["$thread"] = filter.thread;
  }
  return where;
}

function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const NOT_APART = "($apart = '' OR m.thread != $apart OR m.also_in IS NOT NULL)";

export class HistoryIndex {
  readonly #db: Database;
  #apart = "";

  private constructor(db: Database) {
    this.#db = db;
  }

  static open(path: string): HistoryIndex {
    return new HistoryIndex(new Database(path, { readonly: true }));
  }

  close(): void {
    this.#db.close();
  }

  metadata(key: string): string | undefined {
    return (this.#db.query("SELECT value FROM metadata WHERE key = ?1").get(key) as { value: string } | null)?.value;
  }

  keptApart(thread: string | undefined): this {
    this.#apart = thread ?? "";
    return this;
  }

  apartThread(): string | undefined {
    const row = this.#db.query("SELECT thread FROM messages WHERE thread = ?1 LIMIT 1").get(this.#apart) as { thread: string } | null;
    return row?.thread;
  }

  span(): { messages: number; oldest: number; newest: number } | undefined {
    const row = this.#db.query(`SELECT COUNT(*) AS messages, MIN(m.ts) AS oldest, MAX(m.ts) AS newest FROM messages m WHERE m.copy_of IS NULL AND ${NOT_APART} HAVING COUNT(*) > 0`)
      .get({ $apart: this.#apart }) as { messages: number; oldest: number; newest: number } | null;
    return row ?? undefined;
  }

  threads(): string[] {
    return (this.#db.query("SELECT DISTINCT thread FROM messages ORDER BY thread = 'main' DESC, thread").all() as { thread: string }[])
      .map((row) => row.thread);
  }

  #matching(match: ChatLogMatch, query: string, filter: ChatLogFilter): { from: string; params: Record<string, string | number> } {
    const params: Record<string, string | number> = { $apart: filter.thread === undefined ? this.#apart : "" };
    const where = ["m.copy_of IS NULL", NOT_APART, ...filterSql(filter, params)];
    if (match === "words") {
      params["$query"] = query;
      return { from: `FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid WHERE messages_fts MATCH $query AND ${where.join(" AND ")}`, params };
    }
    params["$pattern"] = likePattern(query);
    return { from: `FROM messages m WHERE m.text LIKE $pattern ESCAPE '\\' AND ${where.join(" AND ")}`, params };
  }

  count(match: ChatLogMatch, query: string, filter: ChatLogFilter): number {
    const { from, params } = this.#matching(match, query, filter);
    return (this.#db.query(`SELECT COUNT(*) AS n ${from}`).get(params) as { n: number }).n;
  }

  search(match: ChatLogMatch, query: string, filter: ChatLogFilter, sort: ChatLogSort, limit: number, offset: number): ChatLogHit[] {
    const { from, params } = this.#matching(match, query, filter);
    const order = sort === "oldest" ? "m.ts, m.id" : sort === "best" && match === "words" ? "bm25(messages_fts), m.ts DESC, m.id DESC" : "m.ts DESC, m.id DESC";
    const snippet = match === "words" ? "snippet(messages_fts, 0, '[', ']', '…', 14)" : "NULL";
    return this.#db.query(`SELECT m.*, ${snippet} AS snippet ${from} ORDER BY ${order} LIMIT $limit OFFSET $offset`)
      .all({ ...params, $limit: limit, $offset: offset }) as ChatLogHit[];
  }

  find(msgId: string, thread?: string): ChatLogMessage | undefined {
    const row = thread === undefined
      ? this.#db.query("SELECT * FROM messages WHERE msg_id = ?1 ORDER BY copy_of IS NOT NULL, id LIMIT 1").get(msgId)
      : this.#db.query("SELECT * FROM messages WHERE msg_id = ?1 AND thread = ?2 ORDER BY id LIMIT 1").get(msgId, thread);
    return (row as ChatLogMessage | null) ?? undefined;
  }

  neighbors(row: ChatLogMessage, side: "earlier" | "later", limit: number): ChatLogMessage[] {
    const sql = side === "earlier"
      ? "SELECT * FROM messages WHERE thread = ?1 AND run = ?2 AND seq < ?3 ORDER BY seq DESC LIMIT ?4"
      : "SELECT * FROM messages WHERE thread = ?1 AND run = ?2 AND seq > ?3 ORDER BY seq LIMIT ?4";
    return this.#db.query(sql).all(row.thread, row.run, row.seq, limit) as ChatLogMessage[];
  }

  countRange(thread: string, start: number, end: number): number {
    return (this.#db.query("SELECT COUNT(*) AS n FROM messages WHERE thread = ?1 AND ts BETWEEN ?2 AND ?3")
      .get(thread, start, end) as { n: number }).n;
  }

  range(thread: string, start: number, end: number, offset: number, limit: number): ChatLogMessage[] {
    return this.#db.query("SELECT * FROM messages WHERE thread = ?1 AND ts BETWEEN ?2 AND ?3 ORDER BY ts, seq LIMIT ?5 OFFSET ?4")
      .all(thread, start, end, offset, limit) as ChatLogMessage[];
  }

  between(start: number, end: number): ChatLogMessage[] {
    return this.#db.query(`SELECT m.* FROM messages m WHERE m.copy_of IS NULL AND m.ts BETWEEN $start AND $end AND ${NOT_APART} ORDER BY m.thread = 'main' DESC, m.thread, m.ts, m.seq`)
      .all({ $start: start, $end: end, $apart: this.#apart }) as ChatLogMessage[];
  }
}
