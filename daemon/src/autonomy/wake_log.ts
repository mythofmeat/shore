import type { Database } from "bun:sqlite";
import { shoreLog } from "../log.ts";

import { dirname } from "node:path";
import { characterScope, insertEvent, readEvents, unpack, withStorage } from "../storage/store.ts";

export type WakeEventKind = import("../protocol/operations.ts").WakeEventKind;

const KNOWN_KINDS = new Set<string>([
  "tick_fired",
  "call_failed",
  "message_sent",
  "message_skipped",
  "tool_use",
  "dormant",
  "wake",
  "timeout",
  "dormant_ping",
  "budget_paused",
  "recap_written",
  "recap_missing",
]);

const WAKE_OWN_KINDS = new Set<string>(["tool_use", "message_sent", "message_skipped", "timeout", "budget_paused"]);

export type WakeEvent = import("../protocol/operations.ts").WakeEvent;

/** What set a wake off, kept with the first line of its log so that a list of wakes doesn't read it out of that line's words. */
export type WakeSetOff = import("../protocol/operations.ts").WakeSetOff;

export function encodeEvent(event: WakeEvent): string {
  return JSON.stringify({
    timestamp: event.timestamp,
    kind: event.kind,
    detail: event.detail,
    ...(event.set_off === undefined || event.set_off === null ? {} : { set_off: event.set_off }),
  });
}

function setOffIn(raw: unknown): WakeSetOff | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { thread, schedules, asked, asked_from: from, by_hand: byHand } = raw as Record<string, unknown>;
  if (typeof thread !== "string" || !Array.isArray(schedules)) return undefined;
  return {
    thread,
    schedules: schedules.filter((name) => typeof name === "string"),
    ...(typeof asked === "number" ? { asked } : {}),
    ...(typeof from === "string" ? { asked_from: from } : {}),
    ...(byHand === true ? { by_hand: true } : {}),
  };
}

function parsedJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function decodeEvent(line: string): WakeEvent | undefined {
  const parsed = parsedJson(line);
  if (parsed === null || typeof parsed !== "object") return undefined;

  const { timestamp, kind, detail, set_off: raw } = parsed as Record<string, unknown>;
  if (typeof timestamp !== "string" || typeof detail !== "string") return undefined;
  if (typeof kind !== "string" || !KNOWN_KINDS.has(kind)) return undefined;

  const setOff = setOffIn(raw);
  return { timestamp, kind: kind as WakeEventKind, detail, ...(setOff === undefined ? {} : { set_off: setOff }) };
}

export function wakeEventKey(thread: string, at: string): string {
  return `${thread} ${at}`;
}

interface KeyedEvent {
  event: WakeEvent;
  key: string | undefined;
}

type Pending = KeyedEvent;

export class WakeLog {
  #pending: Pending[] = [];
  readonly #path: string;

  private constructor(path: string) {
    this.#path = path;
  }

  static load(path: string): Promise<WakeLog> {
    return Promise.resolve(new WakeLog(path));
  }

  push(kind: WakeEventKind, detail: string, timestamp: string, key?: string, setOff?: WakeSetOff): (key: string | undefined) => void {
    const pending: Pending = { event: { timestamp, kind, detail, ...(setOff === undefined ? {} : { set_off: setOff }) }, key };
    this.#pending.push(pending);
    return (wake) => {
      pending.key = wake;
    };
  }

  recent(limit: number): WakeEvent[] {
    const waiting = this.#pending.map((each) => each.event);
    try {
      const { data, character } = characterScope(dirname(this.#path));
      const stored = readEvents(data, character, "wake", limit).flatMap((line) => decodeEvent(line) ?? []);
      return [...stored, ...waiting].slice(-limit);
    } catch (error) {
      shoreLog.error(`shore: failed to read retained wake events: ${String(error)}`);
      return waiting.slice(-limit);
    }
  }

  // The wakes that ran, newest first, each as its own lines in the log tell it. A wake is known by the key its lines carry,
  // so one that never opened, and so has no key, is not among them, and neither is one that is still running.
  wakes(limit: number): PastWake[] {
    const stored: KeyedEvent[] = [];
    try {
      const { data, character } = characterScope(dirname(this.#path));
      withStorage(data, (db) => {
        const newest = db.query("SELECT MIN(id) AS first FROM events WHERE character = ?1 AND kind = 'wake' AND event_key IS NOT NULL GROUP BY event_key ORDER BY MAX(id) DESC LIMIT ?2").all(character, limit) as { first: number }[];
        const oldest = newest.length === 0 ? undefined : Math.min(...newest.map((each) => each.first));
        // With nothing of a wake stored under its key, the last first line stored may still belong to one whose other lines wait to be saved.
        const from = firstLineBefore(db, character, oldest ?? Number.MAX_SAFE_INTEGER)?.id ?? oldest;
        if (from === undefined) return;
        for (const row of storedEvents(db, "SELECT id, event_key, content FROM events WHERE character = ?1 AND kind = 'wake' AND id >= ?2 ORDER BY id", character, from)) {
          if (row.event !== undefined) stored.push({ event: row.event, key: row.key ?? undefined });
        }
      });
    } catch (error) {
      shoreLog.error(`shore: failed to read the wakes in the log: ${String(error)}`);
    }
    return wakesIn([...stored, ...this.#pending]).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, limit);
  }

  async flushIfDirty(): Promise<void> {
    if (this.#pending.length === 0) return;
    const path = this.#path;
    try {
      const { data, character } = characterScope(dirname(path));
      withStorage(data, (db) => db.transaction(() => {
        for (const { event, key } of this.#pending) insertEvent(db, { character, kind: "wake", key, timestamp: event.timestamp, content: encodeEvent(event) });
      })());
    } catch (err) {
      shoreLog.error(`shore: failed to flush the wake log at ${path}: ${String(err)}`);
      return;
    }
    this.#pending = [];
  }
}

export interface LoggedWake {
  thread: string;
  at: string;
}

/** A wake that ran, as the Wakes page lists it. */
export interface PastWake extends LoggedWake {
  startedAt: string;
  endedAt: string;
  setOff: WakeSetOff | undefined;
  /** Its first line as the log words it, which is all that says what set off a wake logged before `setOff` was kept. */
  woken: string;
  toolCalls: number;
  /** The tools of its first calls, in the order it used them. */
  tools: string[];
  /** The beginning of each message it sent, as the log has it: the first eighty characters, with a mark where it was cut. */
  sent: string[];
  /** How it ended: by itself, at its limit of time or rounds, stopped by the user, stopped for the user's message, with a failed call, or held by a budget. */
  ended: "finished" | "limit" | "stopped" | "interrupted" | "failed" | "budget";
  /** The log's own line for an ending that is not `finished`. */
  why?: string;
}

const TOOL_LINE = "Tool: ";
const SENT_LINE = "Autonomous message sent: ";
const TOOL_RESULT = " → ";
const TOOLS_SHOWN = 8;

/** The line a wake writes in its log when its call to the model failed, and the one it writes when a usage budget held it. */
export const CALL_FAILED = /^Model call failed on round \d+ — /u;
export const BUDGET_PAUSED = /^Wake paused (?:before|on) round \d+ — /u;

// How a wake ended, from the one line its ending writes. Lines about a push or a message that could not be sent say nothing of the wake's own end.
function endingOf(thread: string, events: readonly WakeEvent[]): Pick<PastWake, "ended" | "why"> {
  const said = (kind: WakeEventKind, begins: RegExp | string): WakeEvent | undefined =>
    events.find((event) => event.kind === kind && (typeof begins === "string" ? event.detail.startsWith(begins) : begins.test(event.detail)));
  const failed = said("call_failed", CALL_FAILED);
  if (failed !== undefined) return { ended: "failed", why: failed.detail.replace(CALL_FAILED, "") };
  const held = said("budget_paused", BUDGET_PAUSED);
  if (held !== undefined) return { ended: "budget", why: held.detail.replace(BUDGET_PAUSED, "") };
  const limit = events.find((event) => event.kind === "timeout");
  if (limit !== undefined) return { ended: "limit", why: limit.detail };
  if (said("wake", `Wake in "${thread}" stopped by `) !== undefined) return { ended: "stopped" };
  if (said("wake", `Wake in "${thread}" stopped for `) !== undefined) return { ended: "interrupted" };
  const changed = said("call_failed", `Wake in "${thread}" stopped: `);
  return changed === undefined ? { ended: "finished" } : { ended: "failed", why: changed.detail };
}

function pastWake(key: string, events: readonly WakeEvent[]): PastWake | undefined {
  const first = events[0];
  const last = events.at(-1);
  const cut = key.lastIndexOf(" ");
  if (first === undefined || last === undefined || cut === -1) return undefined;
  const thread = key.slice(0, cut);
  const began = events.find((event) => event.kind === "tick_fired");
  const tools = events.filter((event) => event.kind === "tool_use" && event.detail.startsWith(TOOL_LINE)).map((event) => event.detail.slice(TOOL_LINE.length).split(TOOL_RESULT)[0] ?? "");
  return {
    thread,
    at: key.slice(cut + 1),
    startedAt: first.timestamp,
    endedAt: last.timestamp,
    setOff: began?.set_off ?? undefined,
    woken: began?.detail ?? "",
    toolCalls: tools.length,
    tools: tools.slice(0, TOOLS_SHOWN),
    sent: events.filter((event) => event.kind === "message_sent").map((event) => event.detail.startsWith(SENT_LINE) ? event.detail.slice(SENT_LINE.length) : ""),
    ...endingOf(thread, events),
  };
}

/**
 * The wakes in a stretch of the log, given oldest line first. A wake's first line is stored without the wake's key when the
 * log was saved while the wake ran, so the last such line before a wake's own lines is taken as its first.
 */
export function wakesIn(lines: Iterable<KeyedEvent>): PastWake[] {
  const wakes = new Map<string, WakeEvent[]>();
  let began: WakeEvent | undefined;
  for (const { event, key } of lines) {
    if (key === undefined) {
      if (event.kind === "tick_fired") began = event;
      continue;
    }
    const own = wakes.get(key) ?? [];
    if (own.length === 0 && began !== undefined && event.kind !== "tick_fired") own.push(began);
    began = undefined;
    own.push(event);
    wakes.set(key, own);
  }
  return [...wakes].flatMap(([key, events]) => pastWake(key, events) ?? []);
}

interface StoredEvent {
  id: number;
  key: string | null;
  event: WakeEvent | undefined;
}

function* storedEvents(db: Database, sql: string, ...params: (string | number)[]): Generator<StoredEvent> {
  for (const row of db.query(sql).iterate(...params) as Iterable<{ id: number; event_key: string | null; content: Uint8Array }>) {
    yield { id: row.id, key: row.event_key, event: decodeEvent(unpack(row.content)) };
  }
}

// The first line of a wake whose other lines begin at `id`: the nearest one before them, when it was stored without a key.
function firstLineBefore(db: Database, character: string, id: number): StoredEvent | undefined {
  for (const row of storedEvents(db, "SELECT id, event_key, content FROM events WHERE character = ?1 AND kind = 'wake' AND id < ?2 ORDER BY id DESC", character, id)) {
    if (row.event?.kind === "tick_fired") return row.key === null ? row : undefined;
  }
  return undefined;
}

function lastTickBy(db: Database, character: string, at: string): StoredEvent | undefined {
  const earlier = "SELECT id, event_key, content FROM events WHERE character = ?1 AND kind = 'wake' AND julianday(timestamp) <= julianday(?2) ORDER BY id DESC";
  for (const row of storedEvents(db, earlier, character, at)) if (row.event?.kind === "tick_fired") return row;
  return undefined;
}

function wroteIt(event: WakeEvent, thread: string): boolean {
  if (WAKE_OWN_KINDS.has(event.kind)) return true;
  if (event.kind === "call_failed") return !event.detail.startsWith("Wake skipped:");
  return event.kind === "wake" && event.detail.startsWith(`Wake in "${thread}" stopped for `);
}

function unkeyedEvents(db: Database, character: string, wake: LoggedWake): number[] {
  const tick = lastTickBy(db, character, wake.at);
  if (tick?.key !== null || tick.event?.detail.startsWith(`Woken in "${wake.thread}" by `) !== true) return [];
  const own = [tick.id];
  for (const row of storedEvents(db, "SELECT id, event_key, content FROM events WHERE character = ?1 AND kind = 'wake' AND id > ?2 ORDER BY id", character, tick.id)) {
    if (row.event?.kind === "tick_fired") break;
    if (row.key === null && row.event !== undefined && wroteIt(row.event, wake.thread)) own.push(row.id);
  }
  return own;
}

export function forgetWakeEvents(characterDir: string, wake: LoggedWake): number {
  const { data, character } = characterScope(characterDir);
  return withStorage(data, (db) => db.transaction(() => {
    const keyed = db.query("DELETE FROM events WHERE character = ?1 AND kind = 'wake' AND event_key = ?2").run(character, wakeEventKey(wake.thread, wake.at)).changes;
    if (keyed > 0) return keyed;
    const ids = unkeyedEvents(db, character, wake);
    return db.query("DELETE FROM events WHERE id IN (SELECT value FROM json_each(?1))").run(JSON.stringify(ids)).changes;
  })());
}
