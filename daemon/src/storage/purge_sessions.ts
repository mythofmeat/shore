
import { storedBook } from "../llm/providers/agent_session_retention.ts";
import { sessionKeyOwner, sessionKeyThread, type SessionRecord } from "../llm/providers/agent_sessions.ts";
import { agyFootprintParts, readAgyStore, writeAgyStore, type AgyThread } from "../llm/providers/agy_sessions.ts";
import { removeClaudeCodeFiles } from "./claude_code_files.ts";
import { withStorage } from "./store.ts";

export interface SessionsGone {
  sessions: number;
  entries: number;
  files: number;
}

export interface AgySessionHolder {
  path: string;
  end(sessionId: string): void;
}

function sessionsOf(record: SessionRecord): string[] {
  return [record.sessionId, ...record.entries.flatMap((entry) => entry.sessionId ?? [])];
}

export function purgeClaudeSessions(data: string, character: string, thread: string, noted: readonly string[], configDirs: readonly string[], temp?: string): SessionsGone {
  const doomed = new Set(noted);
  const entries = withStorage(data, (db) => db.transaction(() => {
    const book = Object.entries(storedBook(db));
    for (const [key, record] of book) {
      if (sessionKeyOwner(key) === character && sessionKeyThread(key) === thread) for (const id of sessionsOf(record)) doomed.add(id);
    }
    for (const [key, record] of book) {
      if (!sessionsOf(record).some((id) => doomed.has(id))) continue;
      for (const id of sessionsOf(record)) doomed.add(id);
      db.query("DELETE FROM agent_sessions WHERE session_key = ?1").run(key);
    }
    let count = 0;
    for (const id of doomed) {
      count += db.query("DELETE FROM agent_transcripts WHERE character = ?1 AND session_id = ?2").run(character, id).changes;
      db.query("DELETE FROM agent_retired_sessions WHERE session_id = ?1").run(id);
    }
    return count;
  })());
  let files = 0;
  for (const id of doomed) files += removeClaudeCodeFiles(id, configDirs, temp);
  return { sessions: doomed.size, entries, files };
}

export function purgeAgySessions(holder: AgySessionHolder, noted: readonly string[]): number {
  const before = new Map<string, number>();
  for (const value of noted) {
    const parts = agyFootprintParts(value);
    if (parts !== undefined) before.set(parts.key, Math.min(before.get(parts.key) ?? parts.before, parts.before));
  }
  if (before.size === 0) return 0;
  const store = readAgyStore(holder.path);
  const ended: AgyThread[] = [];
  for (const [key, count] of before) {
    const thread = store.threads[key];
    if (thread !== undefined && thread.count > count) {
      ended.push(thread);
      delete store.threads[key];
    }
    const copies = store.snapshots[key] ?? [];
    ended.push(...copies.filter((copy) => copy.count > count));
    store.snapshots[key] = copies.filter((copy) => copy.count <= count);
  }
  if (ended.length === 0) return 0;
  writeAgyStore(holder.path, store);
  for (const session of ended) holder.end(session.sessionId);
  return ended.length;
}
