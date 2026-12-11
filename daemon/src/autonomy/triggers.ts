import type { Schedule } from "./schedule_file.ts";
import { asNaive, DAY_MS, naiveInZone, resolveInZone } from "../ledger/zoned.ts";
import { inDayWindow, type DayWindow } from "./tick.ts";

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const ON = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/;

const MINUTE_MS = 60_000;

const EVERY_DAY = WEEKDAYS.map((_day, weekday) => weekday);

export type TriggerWhen =
  | { kind: "every"; everyMs: number }
  | { kind: "at"; weekdays: readonly number[]; minute: number };

export interface Trigger {
  name: string;
  file: string;
  folder: string;
  schedule: Schedule;
  when: TriggerWhen;
  wakes: boolean;
  reason: string | undefined;
  check: string | undefined;
  cooldownMs: number;
  between: DayWindow | undefined;
  thread: string | undefined;
  limitMs: number | undefined;
}

export interface ParsedTriggers {
  triggers: Trigger[];
  problems: string[];
}

export function localDateTime(value: unknown): number | undefined {
  const match = typeof value === "string" ? ON.exec(value.trim()) : null;
  const written = `${match?.[1] ?? ""}T${match?.[2] ?? ""}`;
  const local = Date.parse(`${written}:00Z`);
  return Number.isNaN(local) || new Date(local).toISOString().slice(0, 16) !== written ? undefined : local;
}

export function nextAt(when: Extract<TriggerWhen, { kind: "at" }>, after: number, timeZone: string): number {
  const local = naiveInZone(after, timeZone);
  const midnight = local - (local % DAY_MS);
  const coming = [...WEEKDAYS.keys(), WEEKDAYS.length]
    .map((daysAhead) => midnight + daysAhead * DAY_MS)
    .filter((day) => when.weekdays.includes(new Date(day).getUTCDay()))
    .map((day) => resolveInZone(asNaive(day + when.minute * MINUTE_MS), timeZone));
  return Math.min(...coming.filter((instant) => instant > after));
}

export function scheduledAt(when: TriggerWhen, since: number, timeZone: string): number {
  return when.kind === "every" ? since + when.everyMs : nextAt(when, since, timeZone);
}

export function coolingDown(cooldownMs: number, lastFiredAt: number | undefined, now: number): boolean {
  return lastFiredAt !== undefined && now - lastFiredAt < cooldownMs;
}

function localMinute(instant: number, timeZone: string): number {
  return Math.floor((naiveInZone(instant, timeZone) % DAY_MS) / MINUTE_MS);
}

export function inItsHours(between: DayWindow | undefined, now: number, timeZone: string): boolean {
  return between === undefined || inDayWindow(between, localMinute(now, timeZone));
}

export function nextFiring({ when, between }: Trigger, due: number, timeZone: string): number | undefined {
  if (between === undefined) return due;
  const tried = new Set<number>();
  let at = due;
  for (let minute = localMinute(at, timeZone); !inDayWindow(between, minute); minute = localMinute(at, timeZone)) {
    if (tried.has(minute)) return undefined;
    tried.add(minute);
    if (when.kind === "every") at += Math.ceil((nextAt({ kind: "at", weekdays: EVERY_DAY, minute: between.startMinute }, at, timeZone) - at) / when.everyMs) * when.everyMs;
  }
  return at;
}
