import { dirname } from "node:path";

import { MAIN_THREAD, resolveShoreDirs, rustJoin } from "../../config/dirs.ts";
import { shoreLog } from "../../log.ts";
import { pack, unpack, withStorage } from "../../storage/store.ts";
import { reconcileSessions, retireSession, storedBook } from "./agent_session_retention.ts";
import { forgetAgySessions, type AgyForget } from "./agy_forget.ts";

export const SESSION_KEY_SEPARATOR = "\u0000";

const SESSION_BOOK_FILE = "claude_agent_sessions.json";

export interface DeliveredEntry {
  hash: string;
  uuid?: string;
  sessionId?: string;
}

export const SESSION_BOOK_VERSION = 7;

export interface SessionRecord {
  version: number;
  sessionId: string;
  entries: DeliveredEntry[];
  pendingAssistantUuids?: string[];
  pendingAssistantHashes?: string[];
  storedTranscript?: true;
  model?: string;
  systemNotes?: { anchor: string; text: string }[];
}

export type SessionBook = Record<string, SessionRecord>;

export function sessionKey(character: string, ledger: string, thread: string, scope?: string): string {
  const base = `${character}${SESSION_KEY_SEPARATOR}${ledger}`;
  if (scope !== undefined) return `${base}${SESSION_KEY_SEPARATOR}${thread}${SESSION_KEY_SEPARATOR}${scope}`;
  return thread === MAIN_THREAD ? base : `${base}${SESSION_KEY_SEPARATOR}${thread}`;
}

export function sessionKeyOwner(key: string): string | undefined {
  const parts = key.split(SESSION_KEY_SEPARATOR);
  return parts.length >= 2 && parts.length <= 4 ? parts[0] : undefined;
}

export function sessionKeyThread(key: string): string | undefined {
  const parts = key.split(SESSION_KEY_SEPARATOR);
  if (parts.length === 2) return MAIN_THREAD;
  return parts.length === 3 || parts.length === 4 ? parts[2] : undefined;
}

export function bookPathIn(data: string): string {
  return rustJoin(data, SESSION_BOOK_FILE);
}

export function bookPath(): string {
  return bookPathIn(resolveShoreDirs().data);
}

export function readBook(path: string): SessionBook {
  return withStorage(dirname(path), storedBook);
}

export function readSession(path: string, key: string): SessionRecord | undefined {
  return withStorage(dirname(path), (db) => {
    const row = db.query("SELECT record FROM agent_sessions WHERE session_key = ?1").get(key) as { record: Uint8Array } | null;
    return row === null ? undefined : JSON.parse(unpack(row.record)) as SessionRecord;
  });
}

export function writeBook(path: string, book: SessionBook, nowMs = Date.now()): void {
  withStorage(dirname(path), (db) => db.transaction(() => {
    reconcileSessions(db, storedBook(db), book, nowMs);
    db.run("DELETE FROM agent_sessions");
    const insert = db.query("INSERT INTO agent_sessions(session_key, character, record) VALUES (?1, ?2, ?3)");
    for (const [key, record] of Object.entries(book)) insert.run(key, sessionKeyOwner(key) ?? "", pack(JSON.stringify(record)));
  })());
}

export function writeSession(path: string, key: string, record: SessionRecord, previous?: { record: SessionRecord | undefined }): void {
  const book = readBook(path);
  if (previous !== undefined && JSON.stringify(book[key]) !== JSON.stringify(previous.record)) {
    withStorage(dirname(path), db => retireSession(db, record.sessionId, sessionKeyOwner(key) ?? "", Date.now()));
    return;
  }
  writeBook(path, { ...book, [key]: record });
}

export function withoutThread(
  book: SessionBook,
  character: string,
  thread: string,
): SessionBook | undefined {
  const kept = Object.fromEntries(Object.entries(book).filter(([key]) => sessionKeyOwner(key) !== character || sessionKeyThread(key) !== thread));
  return Object.keys(kept).length === Object.keys(book).length ? undefined : kept;
}

export function forgetThreadSessions(data: string, character: string, thread: string, nowMs = Date.now(), forgetAgy: AgyForget = forgetAgySessions): number {
  const held = forgetAgy((key) => sessionKeyOwner(key) === character && sessionKeyThread(key) === thread);
  if (held > 0) shoreLog.info(`shore: forgot ${String(held)} agy session(s) for ${character} thread ${thread}`);
  const path = bookPathIn(data);
  const book = readBook(path);
  const kept = withoutThread(book, character, thread);
  if (kept === undefined) return 0;
  const dropped = Object.keys(book).length - Object.keys(kept).length;
  writeBook(path, kept, nowMs);
  shoreLog.info(
    `shore: forgot ${String(dropped)} Agent SDK session(s) for ${character} thread ${thread}`,
  );
  return dropped;
}
