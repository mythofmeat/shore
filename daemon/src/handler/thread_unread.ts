import { shoreLog } from "../log.ts";
import { MAIN_THREAD } from "../config/dirs.ts";
import { isUnreadReply, markThreadRead, readThreadsIndex, startReadMarkBefore, threadActivityNow, threadRecord } from "../engine/threads.ts";
import type { ThreadReads } from "../commands/threads.ts";
import type { SuppressPush } from "../notifications.ts";
import type { ThreadUnread } from "../protocol/operations.ts";
import type { ServerMessage } from "../protocol/server.ts";

export interface ThreadUnreadOptions {
  dataDir: string;
  broadcast: (message: ServerMessage) => void;
  now?: () => number;
}

export class ThreadUnreadTracker implements ThreadReads {
  readonly #data: string;
  readonly #broadcast: (message: ServerMessage) => void;
  readonly #now: () => number;
  readonly #readAt = new Map<string, number>();

  constructor(options: ThreadUnreadOptions) {
    this.#data = options.dataDir;
    this.#broadcast = options.broadcast;
    this.#now = options.now ?? Date.now;
  }

  observe(message: ServerMessage): void {
    if (message.type !== "new_message" || typeof message.character !== "string") return;
    const at = Date.parse(message.timestamp);
    if (Number.isNaN(at)) return;
    const character = message.character;
    const thread = message.thread ?? MAIN_THREAD;
    const reply = message.role === "assistant" ? message.content : undefined;
    setTimeout(() => { void this.#follow(character, thread, at, reply); });
  }

  markRead(character: string, thread: string, through: number): ThreadUnread {
    const now = this.#now();
    this.#readAt.set(`${character}\0${thread}`, now);
    markThreadRead(this.#data, character, thread, Math.min(through, now));
    return this.#announce(character, thread);
  }

  recentlyRead(character: string, thread: string, withinMs: number): boolean {
    const seen = this.#readAt.get(`${character}\0${thread}`);
    return seen !== undefined && this.#now() - seen <= withinMs;
  }

  seenAlready(viewing: (character: string, thread: string) => boolean): SuppressPush {
    return (character, thread, event, totalMs) => {
      const quickerThan = (ms: number) => totalMs === undefined || totalMs < ms;
      return event === "message_complete" && thread !== undefined
        && ((quickerThan(30_000) && this.recentlyRead(character, thread, 120_000)) || (quickerThan(15_000) && viewing(character, thread)));
    };
  }

  async #follow(character: string, thread: string, at: number, reply: string | undefined): Promise<void> {
    try {
      const index = await readThreadsIndex(this.#data, character);
      const known = index === undefined ? thread === MAIN_THREAD : threadRecord(index, thread) !== undefined;
      if (!known) return;
      startReadMarkBefore(this.#data, character, thread, at);
      this.#announce(character, thread, isUnreadReply(this.#data, character, thread, at) ? reply : undefined);
    } catch (e) {
      shoreLog.warn(`shore: could not count unread messages in ${character}/${thread}: ${String(e)}`);
    }
  }

  #announce(character: string, thread: string, reply?: string): ThreadUnread {
    const activity = threadActivityNow(this.#data, character, thread);
    const state: ThreadUnread = {
      character,
      thread,
      unread: activity.unread,
      ...(activity.last_active === undefined ? {} : { last_active: activity.last_active }),
      ...(reply === undefined ? {} : { reply }),
    };
    this.#broadcast({ type: "thread_unread", ...state });
    return state;
  }
}
