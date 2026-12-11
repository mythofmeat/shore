// Reads one markdown file as a schedule.
import { basename, dirname, resolve } from "node:path";

import { parseDayWindow } from "../config/app.ts";
import { ConfigDuration } from "../config/duration.ts";
import { isValidThreadId } from "../engine/threads.ts";

export const SETTINGS = ["every", "at", "check", "thread", "limit", "cooldown", "between", "wake", "name"] as const;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const AT = /^(?:(.*\S)\s+)?(\d{1,2}):(\d{2})$/;
const MINUTE_MS = 60_000;
const NAME_CHARS = 64;

export type When =
  | { kind: "every"; everyMs: number }
  | { kind: "at"; weekdays: readonly number[]; minute: number };

export interface Schedule {
  name: string;
  file: string;
  folder: string;
  when: When;
  wakes: boolean;
  text: string;
  check: string | undefined;
  thread: string | undefined;
  limitMs: number | undefined;
  cooldownMs: number | undefined;
  between: { startMinute: number; endMinute: number } | undefined;
}

/** The facts of a problem whose sentence speaks of the character: a folder Shore can't look in, a file it can't read, a check she has no tool to run. */
export type Speaks =
  | { of: "shut"; folder: string; why: string }
  | { of: "unread"; why: string; folder?: string | undefined }
  | { of: "no bash" };

export type FileRead =
  | { kind: "none" }
  | { kind: "problem"; file: string; name: string; problem: string; made?: Speaks }
  | { kind: "schedule"; schedule: Schedule };

interface Frontmatter {
  yaml: string;
  text: string;
}

export function frontmatterOf(content: string): Frontmatter | undefined {
  const text = content.startsWith("﻿") ? content.slice(1) : content;
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end === -1) return undefined;
  return { yaml: lines.slice(1, end).join("\n"), text: lines.slice(end + 1).join("\n").trim() };
}

// Bun's parser gives no place for a mistake, so find the first line that can't be read.
function firstBadLine(yaml: string): number {
  const lines = yaml.split("\n");
  for (let count = 1; count <= lines.length; count += 1) {
    try {
      Bun.YAML.parse(`${lines.slice(0, count).join("\n")}\n`);
    } catch {
      return count + 1;
    }
  }
  return lines.length + 1;
}

export function nameFromPath(file: string): string {
  const base = basename(file).replace(/\.md$/i, "");
  return /^readme$/i.test(base) ? basename(dirname(resolve("/", file))) : base;
}

function list(names: readonly string[]): string {
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function shown(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

class Problem extends Error {}

function length(settings: Record<string, unknown>, setting: string, example: string): number | undefined {
  const value = settings[setting];
  if (value === undefined) return undefined;
  const parsed = ConfigDuration.deserialize(value);
  if ("err" in parsed) throw new Problem(`\`${setting}: ${shown(value)}\` isn't a length of time. Write one like ${example}.`);
  return parsed.ok.asMillis();
}

function when(settings: Record<string, unknown>): When {
  if ((settings["every"] === undefined) === (settings["at"] === undefined)) throw new Problem("It needs one of `every` and `at`, and not both.");
  const everyMs = length(settings, "every", "`30m`, `2h` or `1d`");
  if (everyMs !== undefined) {
    if (everyMs < MINUTE_MS) throw new Problem("`every` can't be shorter than a minute.");
    return { kind: "every", everyMs };
  }
  const value = settings["at"];
  const wrong = new Problem(`\`at: ${shown(value)}\` isn't a time of day. Write one like \`08:00\`, or \`Mon,Thu 09:30\` to keep it to those days.`);
  const match = typeof value === "string" ? AT.exec(value.trim()) : null;
  if (match === null) throw wrong;
  const [, dayNames, hour, minute] = match;
  if (Number(hour) > 23 || Number(minute) > 59) throw wrong;
  const named = (dayNames ?? "").split(/[\s,]+/).filter((day) => day !== "").map((day) => WEEKDAYS.indexOf(day.slice(0, 3).toLowerCase()));
  if (named.includes(-1)) throw wrong;
  const week = WEEKDAYS.map((_day, weekday) => weekday);
  return { kind: "at", weekdays: named.length === 0 ? week : week.filter((weekday) => named.includes(weekday)), minute: Number(hour) * 60 + Number(minute) };
}

function oneLine(settings: Record<string, unknown>, setting: string): string | undefined {
  const value = settings[setting];
  if (value === undefined) return undefined;
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || text.trim() === "") throw new Problem(`\`${setting}\` needs a value.`);
  return text.trim();
}

function schedule(file: string, settings: Record<string, unknown>, text: string, fallbackName: string): Schedule {
  const unknown = Object.keys(settings).filter((setting) => !(SETTINGS as readonly string[]).includes(setting));
  if (unknown.length > 0) throw new Problem(`\`scheduled\` has no setting \`${unknown[0] ?? ""}\`. Its settings are ${list(SETTINGS)}.`);
  const name = oneLine(settings, "name") ?? fallbackName;
  if (name.includes("\n") || Array.from(name).length > NAME_CHARS) throw new Problem(`\`name\` must be one line of at most ${String(NAME_CHARS)} characters.`);
  const timed = when(settings);
  const wakes = settings["wake"] ?? true;
  if (typeof wakes !== "boolean") throw new Problem("`wake` is `true` or `false`.");
  const check = settings["check"];
  if (check !== undefined && (typeof check !== "string" || check.trim() === "")) throw new Problem("`check` must be a command.");
  if (!wakes && check === undefined) throw new Problem("With `wake: false` only its check runs, so it needs a `check`.");
  if (wakes && check === undefined && text === "") throw new Problem("It has nothing to tell a wake. Write text under the frontmatter, or give it a `check`.");
  const thread = oneLine(settings, "thread");
  if (thread !== undefined && !wakes) throw new Problem("With `wake: false` nothing is sent, so it takes no `thread`.");
  if (thread !== undefined && !isValidThreadId(thread)) throw new Problem(`\`thread: ${thread}\` isn't a thread's name.`);
  const limitMs = length(settings, "limit", "`45m` or `2h`");
  if (limitMs !== undefined && !wakes) throw new Problem("With `wake: false` there is no wake, so it takes no `limit`.");
  if (limitMs !== undefined && limitMs < MINUTE_MS) throw new Problem("`limit` can't be shorter than a minute.");
  const cooldownMs = length(settings, "cooldown", "`30m` or `2h`");
  const between = settings["between"] === undefined ? undefined : parseDayWindow(typeof settings["between"] === "string" ? settings["between"] : "");
  if (settings["between"] !== undefined && between === undefined) throw new Problem(`\`between: ${shown(settings["between"])}\` isn't a range of hours. Write one like \`08:00-23:00\`.`);
  return { name, file, folder: dirname(file), when: timed, wakes, text, check: typeof check === "string" ? check.trim() : undefined, thread, limitMs, cooldownMs, between };
}

export function readScheduleFile(file: string, content: string, fallbackName: string = nameFromPath(file)): FileRead {
  const parts = frontmatterOf(content);
  if (parts === undefined) return { kind: "none" };
  const problem = (said: string, name = fallbackName): FileRead => ({ kind: "problem", file, name, problem: said });
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(parts.yaml);
  } catch (error) {
    if (!/^scheduled:/m.test(parts.yaml)) return { kind: "none" };
    const said = (error as Error).message.replace(/^YAML Parse error: /, "");
    return problem(`Its frontmatter isn't valid YAML at line ${String(firstBadLine(parts.yaml))}: ${said}. A value with \`: \` or \` #\` in it needs quotes.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || !("scheduled" in parsed)) return { kind: "none" };
  const section = (parsed as Record<string, unknown>)["scheduled"];
  if (typeof section !== "object" || section === null || Array.isArray(section)) return problem("`scheduled` needs settings under it, like `every: 1h`.");
  const settings = section as Record<string, unknown>;
  const named = typeof settings["name"] === "string" && settings["name"].trim() !== "" && !settings["name"].includes("\n") ? settings["name"].trim() : fallbackName;
  try {
    return { kind: "schedule", schedule: schedule(file, settings, parts.text, fallbackName) };
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    return problem(error.message, named);
  }
}

function span(ms: number): string {
  return ConfigDuration.fromMillis(ms).toString();
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function days(weekdays: readonly number[]): string {
  if (weekdays.length === 7) return "every day";
  if (weekdays.join() === "1,2,3,4,5") return "weekdays";
  const fromMonday = [...weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => DAY_NAMES[day] ?? "");
  return fromMonday.length === 1 ? fromMonday[0] ?? "" : list(fromMonday);
}

// What Shore made of a schedule, in one line. `shore self schedules`, the Wakes page and the
// line she is told once all use it, so she sees a cut check or a wrong thread the same way everywhere.
// `you` is the character as the reader is told of her: "you" to her, and her name to the user.
export function inWords(each: Schedule, home: string, you = "you"): string {
  return [
    each.when.kind === "every" ? `every ${span(each.when.everyMs)}` : `${days(each.when.weekdays)} at ${clock(each.when.minute)}`,
    each.check === undefined ? undefined : each.wakes ? `if \`${each.check}\` prints` : `runs \`${each.check}\``,
    each.between === undefined ? undefined : `between ${clock(each.between.startMinute)} and ${clock(each.between.endMinute)}`,
    each.limitMs === undefined ? undefined : `up to ${span(each.limitMs)}`,
    each.cooldownMs === undefined ? undefined : each.cooldownMs === 0 ? "with no cooldown" : `at least ${span(each.cooldownMs)} apart`,
    each.wakes ? `posts in "${each.thread ?? home}"` : `never wakes ${you}`,
  ].filter((part) => part !== undefined).join(", ");
}
