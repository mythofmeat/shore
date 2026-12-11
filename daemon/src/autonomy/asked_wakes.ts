import { join } from "node:path";

import { shoreLog } from "../log.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { numbered, type AskedWake } from "./asked_list.ts";
import type { News } from "./schedule_status.ts";

export const ASKED_STATE = "asked_wakes.json";

/** What the character is told once about a wake: one she asked for that didn't start or that failed, one the user called off, and one the user stopped. */
export type AskedNews = Exclude<News, { about: "read" }>;

function waiting(raw: unknown): AskedWake | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { number, text, thread, from, at, askedAt, fromWake, schedule, limitMs } = raw as Record<string, unknown>;
  if (typeof number !== "number" || typeof text !== "string" || typeof thread !== "string" || typeof from !== "string") return undefined;
  if (typeof askedAt !== "number" || typeof fromWake !== "boolean" || typeof limitMs !== "number") return undefined;
  return { number, text, thread, from, askedAt, fromWake, limitMs, ...(typeof at === "number" ? { at } : {}), ...(typeof schedule === "string" ? { schedule } : {}) };
}

// A wake as Shore kept it when one could wait per thread: with the thread it was asked in, and no number.
function before(raw: unknown, limitMs: number): Parameters<typeof numbered>[0][number] | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { thread, from, reason, at, startsAt, limitMs: own } = raw as Record<string, unknown>;
  if (typeof thread !== "string" || typeof from !== "string" || typeof reason !== "string" || typeof at !== "number") return undefined;
  return { thread, from, reason, askedAt: at, limitMs: typeof own === "number" ? own : limitMs, ...(typeof startsAt === "number" ? { at: startsAt } : {}) };
}

function told(raw: unknown): AskedNews | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { about, wake: kept, why, at, error, schedule, ranMs, thread, asked } = raw as Record<string, unknown>;
  if (about === "stopped") {
    if (typeof at !== "number" || typeof ranMs !== "number" || typeof thread !== "string") return undefined;
    return { about, thread, at, ranMs, ...(typeof schedule === "string" ? { schedule } : {}), ...(typeof asked === "number" ? { asked } : {}) };
  }
  const wake = waiting(kept);
  if (wake === undefined) return undefined;
  if (about === "called off") return { about, wake };
  if (about === "dropped" && (why === "dormant" || why === "on hold" || why === "archived")) return { about, wake, why };
  if (about === "failed" && typeof at === "number" && typeof error === "string") return { about, wake, at, error };
  return undefined;
}

// The wakes the character asked for that haven't started, each with its number, and what she has yet to be told about one that
// didn't run. Both are kept in one document, so they outlive a restart.
export class AskedWakes {
  readonly #characterDir: string;
  #waiting: AskedWake[] = [];
  #news: AskedNews[] = [];

  constructor(characterDir: string, limitMs: number) {
    this.#characterDir = characterDir;
    try {
      const parsed: unknown = JSON.parse(readDocument(join(characterDir, ASKED_STATE)) ?? "{}");
      if (Array.isArray(parsed)) {
        this.#waiting = numbered(parsed.flatMap((raw) => before(raw, limitMs) ?? []));
      } else if (typeof parsed === "object" && parsed !== null) {
        const { waiting: kept, news } = parsed as Record<string, unknown>;
        this.#waiting = (Array.isArray(kept) ? kept : []).flatMap((raw) => waiting(raw) ?? []);
        this.#news = (Array.isArray(news) ? news : []).flatMap((raw) => told(raw) ?? []);
      }
    } catch (error) {
      shoreLog.error(`shore: could not read the wakes asked for at ${characterDir}: ${String(error)}`);
    }
  }

  list(): readonly AskedWake[] {
    return this.#waiting;
  }

  set(wakes: readonly AskedWake[]): void {
    this.#waiting = [...wakes];
    this.#save();
  }

  tell(news: AskedNews): void {
    this.#news.push(news);
    this.#save();
  }

  // What she hasn't been told yet. It is given once.
  takeNews(): AskedNews[] {
    const news = this.#news;
    if (news.length === 0) return [];
    this.#news = [];
    this.#save();
    return news;
  }

  #save(): void {
    try {
      writeDocument(join(this.#characterDir, ASKED_STATE), JSON.stringify({ waiting: this.#waiting, news: this.#news }));
    } catch (error) {
      shoreLog.error(`shore: could not save the wakes asked for at ${this.#characterDir}: ${String(error)}`);
    }
  }
}
