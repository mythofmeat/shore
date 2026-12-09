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

export function encodeEvent(event: WakeEvent): string {
  return JSON.stringify({
    timestamp: event.timestamp,
    kind: event.kind,
    detail: event.detail,
  });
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

  const { timestamp, kind, detail } = parsed as Record<string, unknown>;
  if (typeof timestamp !== "string" || typeof detail !== "string") return undefined;
  if (typeof kind !== "string" || !KNOWN_KINDS.has(kind)) return undefined;

  return { timestamp, kind: kind as WakeEventKind, detail };
}

export function wakeEventKey(thread: string, at: string): string {
  return `${thread} ${at}`;
}

interface Pending {
  event: WakeEvent;
  key: string | undefined;
}

export class WakeLog {
  #pending: Pending[] = [];
  readonly #path: string;

  private constructor(path: string) {
    this.#path = path;
  }

  static load(path: string): Promise<WakeLog> {
    return Promise.resolve(new WakeLog(path));
  }

  push(kind: WakeEventKind, detail: string, timestamp: string, key?: string): (key: string | undefined) => void {
    const pending: Pending = { event: { timestamp, kind, detail }, key };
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
