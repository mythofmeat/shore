import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { shoreLog } from "../../log.ts";
import { openStorage, unpack } from "../../storage/store.ts";
import { letOthersRun } from "../../util/let_others_run.ts";
import type { SessionBook, SessionRecord } from "./agent_sessions.ts";

const RETIRED_SESSION_RETENTION_MS = 24 * 3_600_000;

export function storedBook(db: Database): SessionBook {
  const rows = db.query("SELECT session_key, record FROM agent_sessions").all() as { session_key: string; record: Uint8Array }[];
  return Object.fromEntries(rows.map((row) => [row.session_key, JSON.parse(unpack(row.record)) as SessionRecord]));
}

function sessionReferences(book: SessionBook): Map<string, string> {
  const refs = new Map<string, string>();
  for (const [key, record] of Object.entries(book)) {
    if (typeof record.sessionId !== "string" || !Array.isArray(record.entries)) throw new Error("Invalid SDK session references; preserving transcripts");
    const character = key.split("\u0000")[0] ?? "";
    refs.set(record.sessionId, character);
    for (const entry of record.entries) {
      if (entry.sessionId !== undefined && typeof entry.sessionId !== "string") throw new Error("Invalid SDK parent session; preserving transcripts");
      if (entry.sessionId !== undefined) refs.set(entry.sessionId, character);
    }
  }
  return refs;
}

export function retireSession(db: Database, sessionId: string, character: string, nowMs: number): void {
  db.query("INSERT OR IGNORE INTO agent_retired_sessions(session_id, character, retired_at) VALUES (?1, ?2, ?3)").run(sessionId, character, nowMs);
}

export function reconcileSessions(db: Database, before: SessionBook, after: SessionBook, nowMs: number): void {
  const active = sessionReferences(after);
  for (const [id, character] of sessionReferences(before)) {
    if (!active.has(id)) retireSession(db, id, character, nowMs);
  }
}

function removeLocalSession(sessionId: string, configDir: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return;
  const projects = join(configDir, "projects");
  if (!existsSync(projects)) return;
  for (const dir of readdirSync(projects, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    rmSync(join(projects, dir.name, `${sessionId}.jsonl`), { force: true });
    rmSync(join(projects, dir.name, sessionId), { recursive: true, force: true });
  }
}

function sessionsInUse(db: Database): Map<string, string> {
  return sessionReferences(storedBook(db));
}

export async function pruneSdkSessions(data: string, nowMs: number, configDirs: readonly string[] = [process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")], stop?: AbortSignal): Promise<number> {
  const stopped = (): boolean => stop?.aborted === true;
  if (stopped()) return 0;
  const db = openStorage(data);
  try {
    let active = sessionsInUse(db);
    for (const id of active.keys()) db.query("DELETE FROM agent_retired_sessions WHERE session_id = ?1").run(id);
    const transcripts = db.query("SELECT DISTINCT session_id, character FROM agent_transcripts").all() as { session_id: string; character: string }[];
    for (const row of transcripts) if (!active.has(row.session_id)) retireSession(db, row.session_id, row.character, nowMs);
    const cutoffMs = nowMs - RETIRED_SESSION_RETENTION_MS;
    let removed = 0;
    const retired = db.query("SELECT session_id, retired_at FROM agent_retired_sessions").all() as { session_id: string; retired_at: number }[];
    for (const row of retired) {
      await letOthersRun();
      if (stopped()) break;
      active = sessionsInUse(db);
      if (active.has(row.session_id) || row.retired_at >= cutoffMs) continue;
      try {
        for (const configDir of configDirs) removeLocalSession(row.session_id, configDir);
        db.transaction(() => {
          db.query("DELETE FROM agent_transcripts WHERE session_id = ?1").run(row.session_id);
          db.query("DELETE FROM agent_retired_sessions WHERE session_id = ?1").run(row.session_id);
        })();
        removed += 1;
      } catch (error) {
        shoreLog.warn(`shore: could not expire SDK session ${row.session_id}: ${String(error)}`);
      }
    }
    return removed;
  } finally {
    db.close();
  }
}
