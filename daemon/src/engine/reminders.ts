import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";

import { characterDataDir } from "../config/dirs.ts";
import { asNaive, DAY_MS, HOUR_MS, MINUTE_MS, naiveInZone, resolveInZone } from "../ledger/zoned.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { Texts, type TextValues } from "../texts/texts.ts";
import { KeyedMutex } from "../util/keyed_mutex.ts";

export const REMINDERS_FILE = "reminders.json";

const ALARMS_FILE = "alarms.json";

const RETIRED = "retired";

export const MAX_NOTE_LENGTH = 4000;

export type ReminderAuthor = "user" | "character";

export interface ReminderFailure {
  at: string;
  text: string;
}

export interface ReminderWaking {
  thread?: string;
  rang: string;
  output?: string;
  check_failed?: string;
  tries: number;
  running?: string;
  failed?: ReminderFailure;
  paused?: string;
}

export interface ReminderRecord {
  id: number;
  at: string;
  every?: string;
  project?: string;
  note: string;
  check?: string;
  cwd?: string;
  created_at: string;
  created_by: ReminderAuthor;
  created_in?: string;
  changed_at?: string;
  changed_by?: ReminderAuthor;
  failed?: ReminderFailure;
  waking?: ReminderWaking;
}

export interface RemindersIndex {
  version: 1;
  next_id: number;
  reminders: ReminderRecord[];
}

export type ReminderErrorKind = "invalid_when" | "invalid_every" | "invalid_note" | "not_found";

export class ReminderError extends Error {
  constructor(
    readonly kind: ReminderErrorKind,
    message: string,
    readonly text: { name: string; values: TextValues },
  ) {
    super(message);
    this.name = "ReminderError";
  }
}

function refusal(kind: ReminderErrorKind, name: string, values: TextValues = {}): ReminderError {
  return new ReminderError(kind, new Texts().always(name, values), { name, values });
}

export function reminderErrorText(texts: Texts, error: ReminderError): string {
  return texts.always(error.text.name, error.text.values);
}

export function remindersFile(data: string, character: string): string {
  return join(characterDataDir(data, character), REMINDERS_FILE);
}

function isReminder(raw: unknown): raw is ReminderRecord {
  if (typeof raw !== "object" || raw === null) return false;
  const record = raw as Record<string, unknown>;
  return typeof record["id"] === "number" && typeof record["at"] === "string" && !Number.isNaN(Date.parse(record["at"])) && typeof record["note"] === "string";
}

function parsed(path: string): unknown {
  try {
    return JSON.parse(readDocument(path) ?? "");
  } catch {
    return undefined;
  }
}

function indexOf(raw: unknown, key: "reminders" | "alarms"): RemindersIndex {
  const given = (raw ?? {}) as Record<string, unknown>;
  const listed = given[key];
  const reminders = Array.isArray(listed) ? listed.filter(isReminder) : [];
  const highest = Math.max(0, ...reminders.map((reminder) => reminder.id));
  const next = typeof given["next_id"] === "number" && Number.isSafeInteger(given["next_id"]) ? given["next_id"] : 1;
  return { version: 1, next_id: Math.max(next, highest + 1), reminders };
}

export function readReminders(data: string, character: string): RemindersIndex {
  return indexOf(parsed(remindersFile(data, character)), "reminders");
}

export function adoptAlarms(data: string, character: string): number | undefined {
  const dir = characterDataDir(data, character);
  const old = join(dir, ALARMS_FILE);
  const raw = parsed(old);
  if (raw === undefined || readDocument(remindersFile(data, character)) !== undefined) return undefined;
  const index = indexOf(raw, "alarms");
  writeReminders(data, character, index);
  mkdirSync(join(dir, RETIRED), { recursive: true });
  renameSync(old, join(dir, RETIRED, ALARMS_FILE));
  return index.reminders.length;
}

const reminderFiles = new KeyedMutex();

export async function changeReminders<T>(data: string, character: string, change: (index: RemindersIndex) => { index: RemindersIndex; value: T }): Promise<T> {
  return await reminderFiles.withKey(`${data}\u0000${character}`, async () => {
    const { index, value } = change(readReminders(data, character));
    writeReminders(data, character, index);
    return value;
  });
}

export function writeReminders(data: string, character: string, index: RemindersIndex): void {
  writeDocument(remindersFile(data, character), `${JSON.stringify(index, null, 2)}\n`);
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

export interface NewReminder {
  at: number;
  every?: Every | undefined;
  project?: string | undefined;
  note: string;
  check?: string | undefined;
  cwd?: string | undefined;
  by: ReminderAuthor;
  createdIn?: string | undefined;
}

export function cleanNote(raw: string): string {
  const note = raw.trim();
  if (note === "") throw refusal("invalid_note", "reminders_note_empty");
  if (note.length > MAX_NOTE_LENGTH) throw refusal("invalid_note", "reminders_note_long", { max: String(MAX_NOTE_LENGTH) });
  return note;
}

export function requireWhen(raw: string, now: number, timeZone: string): number {
  const at = parseWhen(raw, now, timeZone);
  if (at === undefined) throw refusal("invalid_when", "reminders_when_form", { when: raw.trim() });
  if (at <= now) throw refusal("invalid_when", "reminders_when_past", { when: raw.trim() });
  return at;
}

export function requireEvery(raw: string): Every {
  const every = parseEvery(raw);
  if (every === undefined) throw refusal("invalid_every", "reminders_every_form", { every: raw.trim() });
  return every;
}

export function withNewReminder(index: RemindersIndex, reminder: NewReminder, now: number): { index: RemindersIndex; reminder: ReminderRecord } {
  const check = reminder.check?.trim() ?? "";
  const record: ReminderRecord = {
    id: index.next_id,
    at: new Date(reminder.at).toISOString(),
    ...(reminder.every === undefined ? {} : { every: everyKey(reminder.every) }),
    ...(reminder.project === undefined ? {} : { project: reminder.project }),
    note: cleanNote(reminder.note),
    ...(check === "" ? {} : { check }),
    ...(check === "" || reminder.cwd === undefined ? {} : { cwd: reminder.cwd }),
    created_at: new Date(now).toISOString(),
    created_by: reminder.by,
    ...(reminder.createdIn === undefined ? {} : { created_in: reminder.createdIn }),
  };
  return { index: { version: 1, next_id: index.next_id + 1, reminders: [...index.reminders, record] }, reminder: record };
}

export function withoutReminder(index: RemindersIndex, id: number): { index: RemindersIndex; reminder: ReminderRecord } {
  const reminder = index.reminders.find((each) => each.id === id);
  if (reminder === undefined) throw refusal("not_found", "reminders_not_found", { id: String(id) });
  return { index: { ...index, reminders: index.reminders.filter((each) => each !== reminder) }, reminder };
}

export interface ReminderEdit {
  at?: number | undefined;
  every?: Every | null | undefined;
  project?: string | null | undefined;
  note?: string | undefined;
  check?: string | null | undefined;
  cwd?: string | null | undefined;
}

export interface ReminderChange {
  when?: string | undefined;
  note?: string | undefined;
  every?: string | null | undefined;
  check?: string | null | undefined;
  cwd?: string | null | undefined;
}

export function requireEdit(change: ReminderChange, now: number, timeZone: string): ReminderEdit {
  return {
    ...(change.when === undefined ? {} : { at: requireWhen(change.when, now, timeZone) }),
    ...(change.every === undefined ? {} : { every: change.every === null || change.every.trim() === "" ? null : requireEvery(change.every) }),
    note: change.note,
    check: change.check,
    cwd: change.cwd,
  };
}

function blankAsNone(value: string | null | undefined, kept: string | undefined): string | undefined {
  if (value === undefined) return kept;
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? undefined : trimmed;
}

function wakingAfterEdit(waking: ReminderWaking | undefined, ringsAnew: boolean): ReminderWaking | undefined {
  if (waking?.paused === undefined || !ringsAnew) return waking;
  const { paused: _was, ...tried } = waking;
  return tried.thread === undefined ? undefined : tried;
}

export function withReminderEdit(index: RemindersIndex, id: number, edit: ReminderEdit, by: ReminderAuthor, now: number): { index: RemindersIndex; reminder: ReminderRecord; changed: boolean } {
  const reminder = index.reminders.find((each) => each.id === id);
  if (reminder === undefined) throw refusal("not_found", "reminders_not_found", { id: String(id) });
  const at = edit.at === undefined ? reminder.at : new Date(edit.at).toISOString();
  const every = edit.every === undefined ? reminder.every : edit.every === null ? undefined : everyKey(edit.every);
  const project = edit.project === undefined ? reminder.project : edit.project ?? undefined;
  const note = edit.note === undefined ? reminder.note : cleanNote(edit.note);
  const check = blankAsNone(edit.check, reminder.check);
  const cwd = check === undefined ? undefined : blankAsNone(edit.cwd, reminder.cwd);
  if (at === reminder.at && every === reminder.every && project === reminder.project && note === reminder.note && check === reminder.check && cwd === reminder.cwd) return { index, reminder, changed: false };
  const waking = wakingAfterEdit(reminder.waking, at !== reminder.at || check !== reminder.check || cwd !== reminder.cwd);
  const next: ReminderRecord = {
    id: reminder.id,
    at,
    ...(every === undefined ? {} : { every }),
    ...(project === undefined ? {} : { project }),
    note,
    ...(check === undefined ? {} : { check }),
    ...(cwd === undefined ? {} : { cwd }),
    created_at: reminder.created_at,
    created_by: reminder.created_by,
    ...(reminder.created_in === undefined ? {} : { created_in: reminder.created_in }),
    changed_at: new Date(now).toISOString(),
    changed_by: by,
    ...(reminder.failed === undefined || check !== reminder.check ? {} : { failed: reminder.failed }),
    ...(waking === undefined ? {} : { waking }),
  };
  return { index: { ...index, reminders: index.reminders.map((each) => each === reminder ? next : each) }, reminder: next, changed: true };
}

export function dueReminders(index: RemindersIndex, now: number): ReminderRecord[] {
  return index.reminders.filter((reminder) => Date.parse(reminder.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id);
}

export function afterRinging(index: RemindersIndex, id: number, now: number, timeZone: string, failed?: string): RemindersIndex {
  const reminder = index.reminders.find((each) => each.id === id);
  if (reminder === undefined) return index;
  const every = reminder.every === undefined ? undefined : parseEvery(reminder.every);
  if (every === undefined) return { ...index, reminders: index.reminders.filter((each) => each !== reminder) };
  const { failed: _failed, waking: _waking, ...rest } = reminder;
  const next: ReminderRecord = {
    ...rest,
    at: new Date(nextAfter(Date.parse(reminder.at), every, now, timeZone)).toISOString(),
    ...(failed === undefined ? {} : { failed: { at: new Date(now).toISOString(), text: failed } }),
  };
  return { ...index, reminders: index.reminders.map((each) => each === reminder ? next : each) };
}

export function goesOffAgain(reminder: ReminderRecord): boolean {
  return reminder.every !== undefined && parseEvery(reminder.every) !== undefined;
}

const INSTANCE = crypto.randomUUID();

const LONGEST_RETRY_MS = HOUR_MS;

export function retryDelayMs(tries: number): number {
  return Math.min(LONGEST_RETRY_MS, MINUTE_MS * 2 ** (tries - 1));
}

function withWaking(index: RemindersIndex, id: number, change: (reminder: ReminderRecord) => { at?: number; waking: ReminderWaking } | undefined): { index: RemindersIndex; reminder: ReminderRecord | undefined } {
  const reminder = index.reminders.find((each) => each.id === id);
  const changed = reminder === undefined ? undefined : change(reminder);
  if (reminder === undefined || changed === undefined) return { index, reminder: undefined };
  const next: ReminderRecord = { ...reminder, ...(changed.at === undefined ? {} : { at: new Date(changed.at).toISOString() }), waking: changed.waking };
  return { index: { ...index, reminders: index.reminders.map((each) => each === reminder ? next : each) }, reminder: next };
}

export function wakeBegun(index: RemindersIndex, id: number, { paused: _paused, ...waking }: ReminderWaking, now: number): { index: RemindersIndex; reminder: ReminderRecord | undefined } {
  return withWaking(index, id, () => ({ at: now + retryDelayMs(waking.tries), waking: { ...waking, running: INSTANCE } }));
}

export function wakeFailed(index: RemindersIndex, id: number, problem: string, now: number): { index: RemindersIndex; reminder: ReminderRecord | undefined } {
  return withWaking(index, id, (reminder) => {
    if (reminder.waking === undefined) return undefined;
    const { running: _running, ...waking } = reminder.waking;
    return { at: now + retryDelayMs(waking.tries), waking: { ...waking, failed: { at: new Date(now).toISOString(), text: problem } } };
  });
}

export function wakePaused(index: RemindersIndex, id: number, { running: _running, ...waking }: ReminderWaking, why: string): { index: RemindersIndex; reminder: ReminderRecord | undefined } {
  return withWaking(index, id, () => ({ waking: { ...waking, paused: why } }));
}

export function upcoming(index: RemindersIndex): ReminderRecord[] {
  return index.reminders.filter((reminder) => reminder.waking?.running !== INSTANCE).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id);
}
