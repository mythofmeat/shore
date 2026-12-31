import { INTERRUPTED_REPLY_NOTE } from "./interrupted_note.ts";
import { isRealUserTurn } from "./versions.ts";

interface Entry {
  role: string;
  content: string;
  content_blocks: readonly { type: string }[];
}

export interface LastReply<T> {
  start: number;
  before: T[];
  reply: T[];
  later: T[];
}

export function isInstruction(message: Pick<Entry, "role" | "content">): boolean {
  return message.role === "system" && message.content !== INTERRUPTED_REPLY_NOTE;
}

export function lastReply<T extends Entry>(messages: readonly T[]): LastReply<T> {
  const start = messages.findLastIndex(isRealUserTurn) + 1;
  const since = messages.slice(start);
  const written = since.findIndex((message) => message.role === "assistant");
  const waiting = written === -1 ? since : since.slice(0, written);
  return {
    start,
    before: waiting.filter(isInstruction),
    reply: since.filter((message) => !isInstruction(message)),
    later: since.slice(waiting.length).filter(isInstruction),
  };
}
