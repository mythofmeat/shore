import type { Database } from "bun:sqlite";
import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";

import { appendTranscript } from "../llm/providers/claude_agent_history.ts";
import { shoreLog } from "../log.ts";
import { hasLegacyState } from "./legacy_state.ts";
import { databasePath, unpack, withStorage } from "./store.ts";

const decoded = (part: string | undefined): string => Buffer.from(part ?? "", "base64url").toString();

export function adoptAgentState(db: Database): number {
  if (!hasLegacyState(db)) return 0;
  return db.transaction(() => {
    const sessions = db.query("SELECT path, character, content FROM state_files WHERE path GLOB 'sdk_sessions/*'").all() as { path: string; character: string; content: Uint8Array }[];
    for (const row of sessions) {
      db.query("INSERT OR IGNORE INTO agent_sessions(session_key, character, record) VALUES (?1, ?2, ?3)").run(decoded(row.path.split("/").at(-1)), row.character, row.content);
    }
    for (const row of db.query("SELECT character, content FROM state_files WHERE path GLOB 'sdk_retired/*'").all() as { character: string; content: Uint8Array }[]) {
      const { sessionId, retiredAt } = JSON.parse(unpack(row.content)) as { sessionId: string; retiredAt: number };
      db.query("INSERT OR IGNORE INTO agent_retired_sessions(session_id, character, retired_at) VALUES (?1, ?2, ?3)").run(sessionId, row.character, retiredAt);
    }
    const transcripts = db.query("SELECT path, content FROM state_files WHERE path GLOB 'sdk_transcripts/*'").all() as { path: string; content: Uint8Array }[];
    for (const row of transcripts) {
      const [, , character, sessionId, subpath] = row.path.split("/");
      const lines = db.query("SELECT content FROM state_lines WHERE path = ?1 ORDER BY seq").all(row.path) as { content: Uint8Array }[];
      const entries = db.query("SELECT 1 FROM state_collections WHERE path = ?1").get(row.path) === null
        ? JSON.parse(unpack(row.content)) as SessionStoreEntry[]
        : lines.map((line) => JSON.parse(unpack(line.content)) as SessionStoreEntry);
      appendTranscript(db, decoded(character), decoded(sessionId), decoded(subpath), entries);
    }
    db.run("DELETE FROM state_files WHERE path GLOB 'sdk_sessions/*' OR path GLOB 'sdk_retired/*' OR path GLOB 'sdk_transcripts/*'");
    return sessions.length + transcripts.length;
  })();
}

export function moveAgentStateOutOfFiles(data: string): boolean {
  try {
    const moved = withStorage(data, adoptAgentState);
    if (moved > 0) shoreLog.info(`shore: moved ${String(moved)} Agent SDK sessions and transcripts in ${databasePath(data)} into tables of their own`);
    return true;
  } catch (error) {
    shoreLog.warn(`shore: could not move the Agent SDK's sessions in ${databasePath(data)} into their tables, so they are kept as they were until a later start succeeds: ${String(error)}`);
    return false;
  }
}
