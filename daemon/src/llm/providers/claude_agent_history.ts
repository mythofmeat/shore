import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import type { Database } from "bun:sqlite";
import type { SessionKey, SessionStore, SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type { ContentBlock } from "../../engine/types.ts";
import { pack, unpack, withStorage } from "../../storage/store.ts";
import { imageBlobs, imageCacheFor, withImageData, withImageReferences } from "../../storage/image_blobs.ts";
import type { SidecarRequest } from "../types.ts";
import { ToolNames } from "./claude_agent_tools.ts";
import { sessionKeyOwner } from "./agent_sessions.ts";
import { limitImageBlocks } from "../prepare_images.ts";
import { CLAUDE_AGENT_MAX_IMAGE_EDGE } from "../image_settings.ts";
import { RESUME_PROMPT } from "./claude_agent_injections.ts";
import { characterTexts } from "../../texts/texts.ts";

export function nativeHistoryStore(book: string, conversation: string): SessionStore {
  const data = dirname(book);
  const character = sessionKeyOwner(conversation) ?? "";
  const cache = imageCacheFor(data);
  const blobs = cache === undefined ? undefined : imageBlobs(cache, character, true);
  return {
    load: (key) => Promise.resolve(withStorage(data, (db) => {
      const rows = db.query("SELECT entry FROM agent_transcripts WHERE character = ?1 AND session_id = ?2 AND subpath = ?3 ORDER BY seq")
        .all(character, key.sessionId, key.subpath ?? "") as { entry: Uint8Array }[];
      if (rows.length === 0) return null;
      return withImageData(rows.map((row) => JSON.parse(unpack(row.entry)) as SessionStoreEntry), blobs, () => characterTexts(character));
    })),
    append: async (key, added) => {
      const stored = blobs === undefined ? added : added.map((entry) => withImageReferences(entry, blobs));
      withStorage(data, (db) => db.transaction(() => appendTranscript(db, character, key.sessionId, key.subpath ?? "", stored))());
    },
  };
}

export function appendTranscript(db: Database, character: string, sessionId: string, subpath: string, entries: readonly SessionStoreEntry[]): void {
  let seq = (db.query("SELECT coalesce(max(seq) + 1, 0) AS seq FROM agent_transcripts WHERE character = ?1 AND session_id = ?2 AND subpath = ?3")
    .get(character, sessionId, subpath) as { seq: number }).seq;
  const insert = db.query(`INSERT INTO agent_transcripts(character, session_id, subpath, seq, uuid, entry) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT(character, session_id, subpath, uuid) DO UPDATE SET entry = excluded.entry`);
  for (const entry of entries) insert.run(character, sessionId, subpath, seq++, entry.uuid ?? null, pack(JSON.stringify(entry)));
}

export function throwawayHistoryStore(): SessionStore {
  const sessions = new Map<string, SessionStoreEntry[]>();
  const pathOf = (key: SessionKey) => `${key.sessionId}/${key.subpath ?? ""}`;
  return {
    load: (key) => Promise.resolve(sessions.get(pathOf(key)) ?? null),
    append: async (key, added) => {
      sessions.set(pathOf(key), [...(sessions.get(pathOf(key)) ?? []), ...added]);
    },
  };
}

export async function seedNativeHistory(req: SidecarRequest, sessionStore: SessionStore): Promise<{
  sessionId: string;
  assistantUuids: Map<number, string>;
  sessionStore: SessionStore;
  promptContent: ContentBlock[];
}> {
  const current = req.messages.at(-1);
  if (current?.role !== "user") {
    throw new Error("Claude Agent SDK: native history must end with a user turn to continue.");
  }
  const results = current.content.filter((block) => block.type === "tool_result");
  const rest = current.content.filter((block) => block.type !== "tool_result");
  const history = results.length === 0 ? req.messages.slice(0, -1) : [...req.messages.slice(0, -1), { ...current, content: results }];
  const sessionId = randomUUID();
  const assistantUuids = new Map<number, string>();
  const names = new ToolNames(req.tools ?? []);
  const timestamp = new Date().toISOString();
  let parentUuid: string | null = null;
  const entries: SessionStoreEntry[] = [];
  for (const [index, message] of history.entries()) {
    const uuid = randomUUID();
    const content = (await limitImageBlocks(message.content, CLAUDE_AGENT_MAX_IMAGE_EDGE)).map((block) => block.type === "tool_use"
      ? { ...block, name: names.wireOf(block.name) ?? block.name } : block);
    const entry: SessionStoreEntry = {
      type: message.role,
      uuid,
      parentUuid,
      sessionId,
      timestamp,
      cwd: req.context?.workspace_dir ?? tmpdir(),
      isSidechain: false,
      userType: "external",
      message: {
        role: message.role,
        content,
        ...(message.role === "assistant" ? {
          id: `msg_${uuid}`,
          type: "message",
          model: message.model ?? req.model,
          stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        } : {}),
      },
    };
    if (message.role === "assistant") assistantUuids.set(index, uuid);
    parentUuid = uuid;
    entries.push(entry);
  }
  await sessionStore.append({ projectKey: "", sessionId }, entries);
  return {
    sessionId,
    assistantUuids,
    promptContent: results.length === 0 ? current.content : rest.length > 0 ? rest : [{ type: "text", text: RESUME_PROMPT }],
    sessionStore,
  };
}
