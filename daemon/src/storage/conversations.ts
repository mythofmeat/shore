import type { Database } from "bun:sqlite";
import { basename, dirname, join } from "node:path";

import { MAIN_THREAD, threadDataDir } from "../config/dirs.ts";
import { pack, unpack, withStorage } from "./store.ts";

export interface Conversation {
  readonly data: string;
  readonly character: string;
  readonly thread: string;
}

export interface ConversationMark { revision: number; last: number }

export const conversationOf = (data: string, character: string, thread: string): Conversation => ({ data, character, thread });

export function conversationIn(threadDir: string): Conversation {
  const characterDir = dirname(dirname(threadDir));
  return { data: dirname(characterDir), character: basename(characterDir), thread: basename(threadDir) };
}

export function archivedConversation(dbPath: string, archiveKey: string): Conversation {
  const [character = "", thread = MAIN_THREAD] = archiveKey.split("/");
  return { data: dirname(dbPath), character, thread };
}

export const conversationPath = (conversation: Conversation): string =>
  join(threadDataDir(conversation.data, conversation.character, conversation.thread), "active.jsonl");

export const conversationLines = (content: string): string[] => content.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function stored<T>(conversation: Conversation, run: (db: Database, character: string, thread: string) => T): T {
  return withStorage(conversation.data, (db) => run(db, conversation.character, conversation.thread));
}

function revise(db: Database, character: string, thread: string): void {
  db.query(`INSERT INTO conversations(character, thread, revision) VALUES (?1, ?2, abs(random() % 1000000000))
    ON CONFLICT(character, thread) DO UPDATE SET revision = revision + 1`).run(character, thread);
}

function append(db: Database, character: string, thread: string, lines: readonly string[]): void {
  let seq = (db.query("SELECT coalesce(max(seq) + 1, 0) AS seq FROM conversation_lines WHERE character = ?1 AND thread = ?2").get(character, thread) as { seq: number }).seq;
  const insert = db.query("INSERT INTO conversation_lines(character, thread, seq, content) VALUES (?1, ?2, ?3, ?4)");
  for (const line of lines) insert.run(character, thread, seq++, pack(line));
}

export function replaceConversation(db: Database, character: string, thread: string, content: string): void {
  revise(db, character, thread);
  db.query("DELETE FROM conversation_lines WHERE character = ?1 AND thread = ?2").run(character, thread);
  append(db, character, thread, conversationLines(content));
}

export function readConversation(conversation: Conversation): string | undefined {
  return stored(conversation, (db, character, thread) => {
    if (db.query("SELECT 1 FROM conversations WHERE character = ?1 AND thread = ?2").get(character, thread) === null) return undefined;
    const rows = db.query("SELECT content FROM conversation_lines WHERE character = ?1 AND thread = ?2 ORDER BY seq").all(character, thread) as { content: Uint8Array }[];
    return rows.map((row) => unpack(row.content)).join("");
  });
}

export function writeConversation(conversation: Conversation, content: string): void {
  stored(conversation, (db, character, thread) => db.transaction(() => replaceConversation(db, character, thread, content))());
}

export function startConversation(conversation: Conversation, initial: () => string, repair = false): void {
  stored(conversation, (db, character, thread) => db.transaction(() => {
    if (!repair && db.query("SELECT 1 FROM conversations WHERE character = ?1 AND thread = ?2").get(character, thread) !== null) return;
    replaceConversation(db, character, thread, initial());
  })());
}

export function appendConversationLine(conversation: Conversation, line: string): void {
  stored(conversation, (db, character, thread) => db.transaction(() => {
    db.query("INSERT OR IGNORE INTO conversations(character, thread, revision) VALUES (?1, ?2, abs(random() % 1000000000))").run(character, thread);
    append(db, character, thread, [line]);
  })());
}

export function replaceConversationSuffix(conversation: Conversation, keep: number, lines: readonly string[]): void {
  stored(conversation, (db, character, thread) => db.transaction(() => {
    if (db.query("DELETE FROM conversation_lines WHERE character = ?1 AND thread = ?2 AND seq >= ?3").run(character, thread, keep).changes > 0) revise(db, character, thread);
    append(db, character, thread, lines);
  })());
}

export function updateConversationLine(conversation: Conversation, index: number, line: string): void {
  updateConversationLines(conversation, [[index, line]]);
}

export function updateConversationLines(conversation: Conversation, updates: readonly (readonly [number, string])[]): void {
  if (updates.length === 0) return;
  stored(conversation, (db, character, thread) => db.transaction(() => {
    const update = db.query("UPDATE conversation_lines SET content = ?1 WHERE character = ?2 AND thread = ?3 AND seq = ?4");
    for (const [index, line] of updates) {
      const result = update.run(pack(line), character, thread, index);
      if (result.changes !== 1) throw new Error(`Missing message row ${character}/${thread}:${String(index)}`);
    }
    revise(db, character, thread);
  })());
}

export function conversationMark(conversation: Conversation): ConversationMark | undefined {
  return stored(conversation, (db, character, thread) => db.query(`SELECT revision,
      (SELECT coalesce(max(seq), -1) FROM conversation_lines WHERE character = ?1 AND thread = ?2) AS last
    FROM conversations WHERE character = ?1 AND thread = ?2`).get(character, thread) as ConversationMark | null) ?? undefined;
}

export function conversationLinesAfter(conversation: Conversation, last: number): string[] {
  return stored(conversation, (db, character, thread) => (db.query("SELECT content FROM conversation_lines WHERE character = ?1 AND thread = ?2 AND seq > ?3 ORDER BY seq")
    .all(character, thread, last) as { content: Uint8Array }[]).map((row) => unpack(row.content)));
}

export function forgetThreadState(data: string, character: string, thread: string): void {
  withStorage(data, (db) => db.transaction(() => {
    for (const table of ["conversation_lines", "conversations", "prompt_snapshots", "deferred_edits"]) {
      db.query(`DELETE FROM ${table} WHERE character = ?1 AND thread = ?2`).run(character, thread);
    }
  })());
}
