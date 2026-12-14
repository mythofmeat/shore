import { join } from "node:path";

import { characterDataDir } from "../config/dirs.ts";
import { asNaive, DAY_MS, HOUR_MS, MINUTE_MS, naiveInZone, resolveInZone } from "../ledger/zoned.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { Texts, type TextValues } from "../texts/texts.ts";
import { KeyedMutex } from "../util/keyed_mutex.ts";

export const ALARMS_FILE = "alarms.json";

export const MAX_NOTE_LENGTH = 4000;

export type AlarmAuthor = "user" | "character";

export interface AlarmFailure {
  at: string;
  text: string;
}

export interface AlarmWaking {
  thread: string;
  rang: string;
  output?: string;
  check_failed?: string;
  tries: number;
  running?: string;
  failed?: AlarmFailure;
}

export interface AlarmRecord {
  id: number;
  at: string;
  every?: string;
  project?: string;
  note: string;
  check?: string;
  cwd?: string;
  created_at: string;
  created_by: AlarmAuthor;
  created_in?: string;
  failed?: AlarmFailure;
  waking?: AlarmWaking;
}

export interface AlarmsIndex {
  version: 1;
  next_id: number;
  alarms: AlarmRecord[];
}

export type AlarmErrorKind = "invalid_when" | "invalid_every" | "invalid_note" | "not_found";

export class AlarmError extends Error {
  constructor(
    readonly kind: AlarmErrorKind,
    message: string,
    readonly text: { name: string; values: TextValues },
  ) {
    super(message);
    this.name = "AlarmError";
  }
}

function refusal(kind: AlarmErrorKind, name: string, values: TextValues = {}): AlarmError {
  return new AlarmError(kind, new Texts().always(name, values), { name, values });
}

export function alarmErrorText(texts: Texts, error: AlarmError): string {
  return texts.always(error.text.name, error.text.values);
}

export function alarmsFile(data: string, character: string): string {
  return join(characterDataDir(data, character), ALARMS_FILE);
}

function isAlarm(raw: unknown): raw is AlarmRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const record = raw as Record<string, unknown>;
  return typeof record["id"] === "number" && typeof record["at"] === "string" && !Number.isNaN(Date.parse(record["at"])) && typeof record["note"] === "string";
}

export function readAlarms(data: string, character: string): AlarmsIndex {
  let raw: unknown;
  try {
    raw = JSON.parse(readDocument(alarmsFile(data, character)) ?? "");
  } catch {}
  const given = (raw ?? {}) as { next_id?: unknown; alarms?: unknown };
  const alarms = Array.isArray(given.alarms) ? given.alarms.filter(isAlarm) : [];
  const highest = Math.max(0, ...alarms.map((alarm) => alarm.id));
  const next = typeof given.next_id === "number" && Number.isSafeInteger(given.next_id) ? given.next_id : 1;
  return { version: 1, next_id: Math.max(next, highest + 1), alarms };
}

const alarmFiles = new KeyedMutex();

export async function changeAlarms<T>(data: string, character: string, change: (index: AlarmsIndex) => { index: AlarmsIndex; value: T }): Promise<T> {
  return await alarmFiles.withKey(`${data}\u0000${character}`, async () => {
    const { index, value } = change(readAlarms(data, character));
    writeAlarms(data, character, index);
    return value;
  });
}

export function writeAlarms(data: string, character: string, index: AlarmsIndex): void {
  writeDocument(alarmsFile(data, character), `${JSON.stringify(index, null, 2)}\n`);
}

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const CLOCK_12 = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m?\.?$/i;

const CLOCK_24 = /^(\d{1,2}):(\d{2})$/;

const DATED = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](.+))?$/;

const UNIT = "(?:m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?)";

const AFTER = new RegExp(`^(?:in\\s+)?((?:\\d+\\s*${UNIT}\\s*)+)$`, "i");

const SPAN_PART = /(\d+)\s*([a-z]+)/gi;

const EVERY = new RegExp(`^(\\d+)\\s*(${UNIT})$`);

type Unit = Every["unit"];

const UNIT_MS: Readonly<Record<Unit, number>> = { m: MINUTE_MS, h: HOUR_MS, d: DAY_MS, w: 7 * DAY_MS };

const LONGEST_EVERY_MS = 366 * DAY_MS;

const HORIZON_MS = 36_525 * DAY_MS;

function unitOf(word: string): Unit {
  return word.toLowerCase().slice(0, 1) as Unit;
}

function minuteOfDay(text: string): number | undefined {
  const trimmed = text.trim();
  const plain = CLOCK_24.exec(trimmed);
  if (plain !== null) {
    const hour = Number(plain[1]);
    const minute = Number(plain[2]);
    return hour < 24 && minute < 60 ? hour * 60 + minute : undefined;
  }
  const match = CLOCK_12.exec(trimmed);
  if (match === null) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? "0");
  if (hour < 1 || hour > 12 || minute >= 60) return undefined;
  return ((hour % 12) + (match[3]?.toLowerCase() === "p" ? 12 : 0)) * 60 + minute;
}

function dayStart(naive: number): number {
  return naive - (((naive % DAY_MS) + DAY_MS) % DAY_MS);
}

function onDay(day: number, minute: number, timeZone: string): number {
  return resolveInZone(asNaive(day + minute * MINUTE_MS), timeZone);
}

function dated(text: string, timeZone: string): number | undefined {
  const match = DATED.exec(text);
  if (match === null) return undefined;
  const day = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(day).toISOString().slice(0, 10) !== `${match[1] ?? ""}-${match[2] ?? ""}-${match[3] ?? ""}`) return undefined;
  const minute = match[4] === undefined ? 9 * 60 : minuteOfDay(match[4]);
  return minute === undefined ? undefined : onDay(day, minute, timeZone);
}

function spanMs(text: string): number {
  let total = 0;
  for (const part of text.matchAll(SPAN_PART)) total += Number(part[1]) * UNIT_MS[unitOf(part[2] ?? "")];
  return total;
}

function relativeDay(word: string, today: number): number | undefined {
  const lower = word.toLowerCase();
  if (lower === "today") return today;
  if (lower === "tomorrow") return today + DAY_MS;
  if (lower.length < 3) return undefined;
  const weekday = DAY_NAMES.findIndex((name) => name.startsWith(lower));
  if (weekday < 0) return undefined;
  return today + (weekday - new Date(today).getUTCDay()) * DAY_MS;
}

function whenOf(text: string, now: number, timeZone: string): number | undefined {
  const after = AFTER.exec(text);
  if (after !== null) {
    const span = spanMs(after[1] ?? "");
    return span === 0 ? undefined : now + span;
  }
  const exact = dated(text, timeZone);
  if (exact !== undefined) return exact;
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const instant = Date.parse(text);
    return Number.isNaN(instant) ? undefined : instant;
  }
  const today = dayStart(naiveInZone(now, timeZone));
  const [first = "", ...rest] = text.split(/\s+/);
  const day = relativeDay(first, today);
  if (day !== undefined) {
    const minute = rest.length === 0 ? 9 * 60 : minuteOfDay(rest.join(" "));
    if (minute === undefined) return undefined;
    const at = onDay(day, minute, timeZone);
    return at > now || first.toLowerCase() === "today" ? at : onDay(day + 7 * DAY_MS, minute, timeZone);
  }
  const minute = minuteOfDay(text);
  if (minute === undefined) return undefined;
  const at = onDay(today, minute, timeZone);
  return at > now ? at : onDay(today + DAY_MS, minute, timeZone);
}

export function parseWhen(raw: string, now: number, timeZone: string): number | undefined {
  const at = whenOf(raw.trim(), now, timeZone);
  return at === undefined || at - now > HORIZON_MS ? undefined : at;
}

export interface Every {
  count: number;
  unit: "m" | "h" | "d" | "w";
}

const EVERY_WORDS: Record<string, string> = { hourly: "1h", daily: "1d", day: "1d", weekly: "1w", week: "1w", hour: "1h" };

export function parseEvery(raw: string): Every | undefined {
  const text = raw.trim().toLowerCase();
  const match = EVERY.exec(EVERY_WORDS[text] ?? text);
  if (match === null) return undefined;
  const count = Number(match[1]);
  const unit = unitOf(match[2] ?? "");
  return count < 1 || count * UNIT_MS[unit] > LONGEST_EVERY_MS ? undefined : { count, unit };
}

export function everyKey(every: Every): string {
  return `${String(every.count)}${every.unit}`;
}

function stepFrom(at: number, every: Every, steps: number, timeZone: string): number {
  if (every.unit === "m" || every.unit === "h") return at + steps * every.count * UNIT_MS[every.unit];
  const days = steps * every.count * (every.unit === "w" ? 7 : 1);
  return resolveInZone(asNaive(naiveInZone(at, timeZone) + days * DAY_MS), timeZone);
}

export function nextAfter(at: number, every: Every, now: number, timeZone: string): number {
  const span = every.count * UNIT_MS[every.unit];
  let steps = Math.max(1, Math.floor((now - at) / span));
  let next = stepFrom(at, every, steps, timeZone);
  while (next <= now) next = stepFrom(at, every, ++steps, timeZone);
  return next;
}

export interface NewAlarm {
  at: number;
  every?: Every | undefined;
  project?: string | undefined;
  note: string;
  check?: string | undefined;
  cwd?: string | undefined;
  by: AlarmAuthor;
  createdIn?: string | undefined;
}

export function cleanNote(raw: string): string {
  const note = raw.trim();
  if (note === "") throw refusal("invalid_note", "alarms_note_empty");
  if (note.length > MAX_NOTE_LENGTH) throw refusal("invalid_note", "alarms_note_long", { max: String(MAX_NOTE_LENGTH) });
  return note;
}

export function requireWhen(raw: string, now: number, timeZone: string): number {
  const at = parseWhen(raw, now, timeZone);
  if (at === undefined) throw refusal("invalid_when", "alarms_when_form", { when: raw.trim() });
  if (at <= now) throw refusal("invalid_when", "alarms_when_past", { when: raw.trim() });
  return at;
}

export function requireEvery(raw: string): Every {
  const every = parseEvery(raw);
  if (every === undefined) throw refusal("invalid_every", "alarms_every_form", { every: raw.trim() });
  return every;
}

export function withNewAlarm(index: AlarmsIndex, alarm: NewAlarm, now: number): { index: AlarmsIndex; alarm: AlarmRecord } {
  const check = alarm.check?.trim() ?? "";
  const record: AlarmRecord = {
    id: index.next_id,
    at: new Date(alarm.at).toISOString(),
    ...(alarm.every === undefined ? {} : { every: everyKey(alarm.every) }),
    ...(alarm.project === undefined ? {} : { project: alarm.project }),
    note: cleanNote(alarm.note),
    ...(check === "" ? {} : { check }),
    ...(check === "" || alarm.cwd === undefined ? {} : { cwd: alarm.cwd }),
    created_at: new Date(now).toISOString(),
    created_by: alarm.by,
    ...(alarm.createdIn === undefined ? {} : { created_in: alarm.createdIn }),
  };
  return { index: { version: 1, next_id: index.next_id + 1, alarms: [...index.alarms, record] }, alarm: record };
}

export function withoutAlarm(index: AlarmsIndex, id: number): { index: AlarmsIndex; alarm: AlarmRecord } {
  const alarm = index.alarms.find((each) => each.id === id);
  if (alarm === undefined) throw refusal("not_found", "alarms_not_found", { id: String(id) });
  return { index: { ...index, alarms: index.alarms.filter((each) => each !== alarm) }, alarm };
}

export function dueAlarms(index: AlarmsIndex, now: number): AlarmRecord[] {
  return index.alarms.filter((alarm) => Date.parse(alarm.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id);
}

export function afterRinging(index: AlarmsIndex, id: number, now: number, timeZone: string, failed?: string): AlarmsIndex {
  const alarm = index.alarms.find((each) => each.id === id);
  if (alarm === undefined) return index;
  const every = alarm.every === undefined ? undefined : parseEvery(alarm.every);
  if (every === undefined) return { ...index, alarms: index.alarms.filter((each) => each !== alarm) };
  const { failed: _was, ...rest } = alarm;
  const next: AlarmRecord = {
    ...rest,
    at: new Date(nextAfter(Date.parse(alarm.at), every, now, timeZone)).toISOString(),
    ...(failed === undefined ? {} : { failed: { at: new Date(now).toISOString(), text: failed } }),
  };
  return { ...index, alarms: index.alarms.map((each) => each === alarm ? next : each) };
}

export function goesOffAgain(alarm: AlarmRecord): boolean {
  return alarm.every !== undefined && parseEvery(alarm.every) !== undefined;
}

const INSTANCE = crypto.randomUUID();

const LONGEST_RETRY_MS = HOUR_MS;

export function retryDelayMs(tries: number): number {
  return Math.min(LONGEST_RETRY_MS, MINUTE_MS * 2 ** (tries - 1));
}

function withWaking(index: AlarmsIndex, id: number, now: number, wakingOf: (alarm: AlarmRecord) => AlarmWaking | undefined): { index: AlarmsIndex; alarm: AlarmRecord | undefined } {
  const alarm = index.alarms.find((each) => each.id === id);
  const waking = alarm === undefined ? undefined : wakingOf(alarm);
  if (alarm === undefined || waking === undefined) return { index, alarm: undefined };
  const next: AlarmRecord = { ...alarm, at: new Date(now + retryDelayMs(waking.tries)).toISOString(), waking };
  return { index: { ...index, alarms: index.alarms.map((each) => each === alarm ? next : each) }, alarm: next };
}

export function wakeBegun(index: AlarmsIndex, id: number, waking: AlarmWaking, now: number): { index: AlarmsIndex; alarm: AlarmRecord | undefined } {
  return withWaking(index, id, now, () => ({ ...waking, running: INSTANCE }));
}

export function wakeFailed(index: AlarmsIndex, id: number, problem: string, now: number): { index: AlarmsIndex; alarm: AlarmRecord | undefined } {
  return withWaking(index, id, now, (alarm) => {
    if (alarm.waking === undefined) return undefined;
    const { running: _was, ...waking } = alarm.waking;
    return { ...waking, failed: { at: new Date(now).toISOString(), text: problem } };
  });
}

export function upcoming(index: AlarmsIndex): AlarmRecord[] {
  return index.alarms.filter((alarm) => alarm.waking?.running !== INSTANCE).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id);
}
