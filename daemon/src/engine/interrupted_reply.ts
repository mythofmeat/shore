import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { threadDocument } from "../config/dirs.ts";
import { deleteDocument, readDocument } from "../storage/documents.ts";
import { INTERRUPTED_REPLY_NOTE } from "./interrupted_note.ts";
import type { Message } from "./types.ts";

const INSTANCE = crypto.randomUUID();

const markerOf = (data: string, character: string, thread: string) => threadDocument(data, character, thread, "reply_running.json");

export function markReplyRunning(data: string, character: string, thread: string): () => void {
  const marker = markerOf(data, character, thread);
  mkdirSync(dirname(marker), { recursive: true });
  const partial = `${marker}.partial`;
  writeFileSync(partial, JSON.stringify({ instance: INSTANCE }), { mode: 0o600 });
  renameSync(partial, marker);
  return () => { deleteDocument(marker); };
}

export function replyWasInterrupted(data: string, character: string, thread: string): boolean {
  const marker = markerOf(data, character, thread);
  let instance: unknown;
  try {
    instance = (JSON.parse(readDocument(marker) ?? "") as { instance?: unknown }).instance;
  } catch {
    return false;
  }
  if (instance === INSTANCE) return false;
  deleteDocument(marker);
  return true;
}

export function interruptedReplyNote(timestamp: string): Message {
  return {
    msg_id: `m_${crypto.randomUUID()}`,
    role: "system",
    content: INTERRUPTED_REPLY_NOTE,
    images: [],
    content_blocks: [{ type: "text", text: INTERRUPTED_REPLY_NOTE }],
    timestamp,
  };
}
