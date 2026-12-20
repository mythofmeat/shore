import { join } from "node:path";

import { archiveKey } from "../config/dirs.ts";
import { conversationOf } from "../storage/conversations.ts";
import { HISTORY_DB_FILE, HistoryStore } from "./history_store.ts";
import { mergeToolLoopMessages } from "./merge.ts";
import { MessageStore } from "./message_store.ts";
import { threadActivities, type ThreadRecord } from "./threads.ts";
import type { Message } from "./types.ts";

export type ThreadMessage = Message & { thread: string };

interface Turn {
  at: number;
  messages: ThreadMessage[];
}

function turnsIn(thread: ThreadRecord, messages: readonly Message[]): Turn[] {
  const forked = Date.parse(thread.forked_from?.created_at ?? "");
  const turns: Turn[] = [];
  for (const message of mergeToolLoopMessages([...messages])) {
    const at = Date.parse(message.timestamp);
    if (at < forked) continue;
    const placed = { ...message, thread: thread.id };
    const open = turns.at(-1);
    if (open === undefined || message.role === "user") {
      turns.push({ at, messages: [placed] });
      continue;
    }
    open.at = at;
    open.messages.push(placed);
  }
  return turns;
}

export async function latestTurns(data: string, character: string, threads: readonly ThreadRecord[], count: number): Promise<{ turns: number; messages: ThreadMessage[] }> {
  const activity = await threadActivities(data, character, threads.map((thread) => thread.id));
  const active = threads
    .map((thread) => ({ thread, at: Date.parse(activity.get(thread.id)?.last_active ?? "") }))
    .filter(({ at }) => !Number.isNaN(at))
    .sort((a, b) => b.at - a.at);
  let latest: Turn[] = [];
  const tooOld = (at: number): boolean => at <= (latest[count - 1]?.at ?? -Infinity);
  const keep = (turns: readonly Turn[]): void => {
    latest = [...latest, ...turns].sort((a, b) => b.at - a.at).slice(0, count);
  };
  const history = HistoryStore.open(join(data, HISTORY_DB_FILE));
  try {
    for (const { thread, at } of active) {
      if (tooOld(at)) break;
      const store = await MessageStore.load(conversationOf(data, character, thread.id));
      keep(turnsIn(thread, store.messages()));
      const archive = archiveKey(character, thread.id);
      let segment = history.latestEntry(archive);
      while (segment !== undefined && !tooOld(Date.parse(segment.last_message_at ?? ""))) {
        keep(turnsIn(thread, history.readSegment(archive, segment.idx)));
        segment = history.entryBefore(archive, segment.idx);
      }
    }
  } finally {
    history.close();
  }
  const messages = latest.reverse().flatMap((turn) => turn.messages);
  return { turns: latest.length, messages: messages.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)) };
}
