import { basename, dirname, resolve } from "node:path";

import { parseDayWindow } from "../config/app.ts";
import { ConfigDuration } from "../config/duration.ts";
import { MAX_THREAD_PINS } from "../engine/threads.ts";
import type { Texts } from "../texts/texts.ts";

export const SETTINGS = ["every", "at", "when", "after", "follows", "check", "files", "limit", "cooldown", "between", "wake", "name"] as const;

export const EVENTS = ["user_quiet", "status_changed"] as const;

export type ScheduleEvent = (typeof EVENTS)[number];

export const MOST_FILES = MAX_THREAD_PINS - 1;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const AT = /^(?:(.*\S)\s+)?(\d{1,2}):(\d{2})$/;
const MINUTE_MS = 60_000;
const NAME_CHARS = 64;

export const SECTION = /^(?:scheduled:|\[scheduled\])/m;

export type When =
  | { kind: "every"; everyMs: number }
  | { kind: "at"; weekdays: readonly number[]; minute: number }
  | { kind: "event"; event: ScheduleEvent; afterMs: number }
  | { kind: "follows"; schedule: string };

export interface Schedule {
  name: string;
  file: string;
  folder: string;
  when: When;
  wakes: boolean;
  text: string;
  check: string | undefined;
  files: readonly string[];
  limitMs: number | undefined;
  cooldownMs: number | undefined;
  between: { startMinute: number; endMinute: number } | undefined;
}

export type Speaks =
  | { of: "shut"; folder: string; why: string }
  | { of: "unread"; why: string; folder?: string | undefined }
  | { of: "no bash" };

export type FileRead =
  | { kind: "none" }
  | { kind: "problem"; file: string; name: string; problem: string; made?: Speaks }
  | { kind: "schedule"; schedule: Schedule };

interface Frontmatter {
  toml: boolean;
  yaml: string;
  text: string;
}

export function frontmatterOf(content: string): Frontmatter | undefined {
  const text = content.startsWith("﻿") ? content.slice(1) : content;
  const lines = text.split(/\r?\n/);
  const fence = lines[0]?.trimEnd();
  if (fence !== "---" && fence !== "+++") return undefined;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === fence);
  if (end === -1) return undefined;
  return { toml: fence === "+++", yaml: lines.slice(1, end).join("\n"), text: lines.slice(end + 1).join("\n").trim() };
}

function parses(yaml: string): boolean {
  try {
    Bun.YAML.parse(yaml);
  } catch {
    return false;
  }
  return true;
}

function firstBadLine(yaml: string): number {
  const lines = yaml.split("\n");
  return lines.findIndex((_line, index) => !parses(`${lines.slice(0, index + 1).join("\n")}\n`)) + 2;
}

export function nameFromPath(file: string): string {
  const base = basename(file).replace(/\.md$/i, "");
  return /^readme$/i.test(base) ? basename(dirname(resolve("/", file))) : base;
}

function shown(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

class Problem extends Error {}

function length(texts: Texts, settings: Record<string, unknown>, setting: string): number | undefined {
  const value = settings[setting];
  if (value === undefined) return undefined;
  const parsed = ConfigDuration.deserialize(value);
  if ("err" in parsed) throw new Problem(texts.always("schedule_file_length", { setting, value: shown(value) }));
  return parsed.ok.asMillis();
}

function when(texts: Texts, settings: Record<string, unknown>): When {
  if (["every", "at", "when", "follows"].filter((setting) => settings[setting] !== undefined).length !== 1) throw new Problem(texts.always("schedule_file_one_when"));
  if (settings["when"] === undefined && settings["after"] !== undefined) throw new Problem(texts.always("schedule_file_after_alone"));
  const everyMs = length(texts, settings, "every");
  if (everyMs !== undefined) {
    if (everyMs < MINUTE_MS) throw new Problem(texts.always("schedule_file_every_short"));
    return { kind: "every", everyMs };
  }
  const follows = oneLine(texts, settings, "follows");
  if (follows !== undefined) return { kind: "follows", schedule: follows };
  if (settings["when"] !== undefined) return onEvent(texts, settings);
  const value = settings["at"];
  const wrong = new Problem(texts.always("schedule_file_at", { value: shown(value) }));
  const match = typeof value === "string" ? AT.exec(value.trim()) : null;
  if (match === null) throw wrong;
  const [, dayNames, hour, minute] = match;
  if (Number(hour) > 23 || Number(minute) > 59) throw wrong;
  const named = (dayNames ?? "").split(/[\s,]+/).filter((day) => day !== "").map((day) => WEEKDAYS.indexOf(day.slice(0, 3).toLowerCase()));
  if (named.includes(-1)) throw wrong;
  const week = WEEKDAYS.map((_day, weekday) => weekday);
  return { kind: "at", weekdays: named.length === 0 ? week : week.filter((weekday) => named.includes(weekday)), minute: Number(hour) * 60 + Number(minute) };
}

function onEvent(texts: Texts, settings: Record<string, unknown>): When {
  const event = EVENTS.find((each) => each === settings["when"]);
  if (event === undefined) throw new Problem(texts.always("schedule_file_event", { value: shown(settings["when"]) }));
  const afterMs = length(texts, settings, "after");
  if (event === "status_changed" && afterMs !== undefined) throw new Problem(texts.always("schedule_file_no_after"));
  if (event === "user_quiet" && afterMs === undefined) throw new Problem(texts.always("schedule_file_needs_after"));
  return { kind: "event", event, afterMs: afterMs ?? 0 };
}

function oneLine(texts: Texts, settings: Record<string, unknown>, setting: string): string | undefined {
  const value = settings[setting];
  if (value === undefined) return undefined;
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || text.trim() === "") throw new Problem(texts.always("schedule_file_value", { setting }));
  return text.trim();
}

function fileList(texts: Texts, value: unknown): string[] {
  if (value === undefined) return [];
  const listed = typeof value === "string" ? [value] : value;
  if (!Array.isArray(listed) || listed.some((each) => typeof each !== "string" || each.trim() === "" || each.includes("\n"))) throw new Problem(texts.always("schedule_file_files"));
  const files = [...new Set(listed.map((each: string) => each.trim()))];
  if (files.length > MOST_FILES) throw new Problem(texts.always("schedule_file_files_many", { most: String(MOST_FILES) }));
  return files;
}

export function isCommandFile(entry: string): boolean {
  return entry.startsWith("!");
}

function schedule(texts: Texts, file: string, settings: Record<string, unknown>, text: string, fallbackName: string): Schedule {
  const unknown = Object.keys(settings).filter((setting) => !(SETTINGS as readonly string[]).includes(setting));
  if (unknown.length > 0) throw new Problem(texts.always("schedule_file_unknown", { setting: unknown[0] ?? "", settings: SETTINGS.join(", ") }));
  const name = oneLine(texts, settings, "name") ?? fallbackName;
  if (name.includes("\n") || Array.from(name).length > NAME_CHARS) throw new Problem(texts.always("schedule_file_name", { chars: String(NAME_CHARS) }));
  const timed = when(texts, settings);
  const wakes = settings["wake"] ?? true;
  if (typeof wakes !== "boolean") throw new Problem(texts.always("schedule_file_wake"));
  const check = settings["check"];
  if (check !== undefined && (typeof check !== "string" || check.trim() === "")) throw new Problem(texts.always("schedule_file_check"));
  if (!wakes && check === undefined) throw new Problem(texts.always("schedule_file_quiet_no_check"));
  if (wakes && check === undefined && text === "") throw new Problem(texts.always("schedule_file_nothing"));
  const files = fileList(texts, settings["files"]);
  if (files.length > 0 && !wakes) throw new Problem(texts.always("schedule_file_files_no_wake"));
  const limitMs = length(texts, settings, "limit");
  if (limitMs !== undefined && !wakes) throw new Problem(texts.always("schedule_file_limit_no_wake"));
  if (limitMs !== undefined && limitMs < MINUTE_MS) throw new Problem(texts.always("schedule_file_limit_short"));
  const cooldownMs = length(texts, settings, "cooldown");
  const between = settings["between"] === undefined ? undefined : parseDayWindow(typeof settings["between"] === "string" ? settings["between"] : "");
  if (settings["between"] !== undefined && between === undefined) throw new Problem(texts.always("schedule_file_between", { value: shown(settings["between"]) }));
  return { name, file, folder: dirname(file), when: timed, wakes, text, check: typeof check === "string" ? check.trim() : undefined, files, limitMs, cooldownMs, between };
}

export function readScheduleFile(texts: Texts, file: string, content: string, fallbackName: string = nameFromPath(file)): FileRead {
  const parts = frontmatterOf(content);
  if (parts === undefined) return { kind: "none" };
  const problem = (said: string, name = fallbackName): FileRead => ({ kind: "problem", file, name, problem: said });
  let parsed: unknown;
  try {
    parsed = parts.toml ? Bun.TOML.parse(parts.yaml) : Bun.YAML.parse(parts.yaml);
  } catch (error) {
    if (!SECTION.test(parts.yaml)) return { kind: "none" };
    if (parts.toml) return problem(texts.always("schedule_file_toml", { error: (error as Error).message }));
    const said = (error as Error).message.replace(/^YAML Parse error: /, "");
    return problem(texts.always("schedule_file_yaml", { line: String(firstBadLine(parts.yaml)), error: said }));
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || !("scheduled" in parsed)) return { kind: "none" };
  const section = (parsed as Record<string, unknown>)["scheduled"];
  if (typeof section !== "object" || section === null || Array.isArray(section)) return problem(texts.always("schedule_file_section"));
  const settings = section as Record<string, unknown>;
  const named = typeof settings["name"] === "string" && settings["name"].trim() !== "" && !settings["name"].includes("\n") ? settings["name"].trim() : fallbackName;
  try {
    return { kind: "schedule", schedule: schedule(texts, file, settings, parts.text, fallbackName) };
  } catch (error) {
    return problem((error as Error).message, named);
  }
}

export function list(names: readonly string[]): string {
  return names.length === 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

function span(ms: number): string {
  return ConfigDuration.fromMillis(ms).toString();
}

function clock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function days(texts: Texts, weekdays: readonly number[], time: string): string {
  const fromMonday = [...weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => DAY_NAMES[day] ?? "");
  return texts.render("schedule_does_at", { every_day: weekdays.length === 7 ? "yes" : undefined, weekdays: weekdays.join() === "1,2,3,4,5" ? "yes" : undefined, days: list(fromMonday), time }) ?? "";
}

function whenInWords(texts: Texts, timing: When, user: string): string | undefined {
  switch (timing.kind) {
    case "every": return texts.render("schedule_does_every", { length: span(timing.everyMs) });
    case "at": return days(texts, timing.weekdays, clock(timing.minute));
    case "follows": return texts.render("schedule_does_follows", { name: timing.schedule });
    case "event": return texts.render("schedule_does_event", { quiet: timing.event === "user_quiet" ? span(timing.afterMs) : undefined, user });
  }
}

function howItRuns(texts: Texts, each: Schedule, user: string): (string | undefined)[] {
  const say = (name: string, values: Record<string, string | undefined> = {}): string | undefined => texts.render(name, values);
  return [
    whenInWords(texts, each.when, user),
    each.check === undefined ? undefined : say(each.wakes ? "schedule_does_if_prints" : "schedule_does_runs", { check: each.check }),
    each.between === undefined ? undefined : say("schedule_does_between", { from: clock(each.between.startMinute), to: clock(each.between.endMinute) }),
    each.limitMs === undefined ? undefined : say("schedule_does_limit", { length: span(each.limitMs) }),
    each.cooldownMs === undefined ? undefined : say("schedule_does_cooldown", { length: each.cooldownMs === 0 ? undefined : span(each.cooldownMs) }),
  ];
}

function joined(parts: readonly (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined && part !== "").join(", ");
}

export function runsInWords(texts: Texts, each: Schedule, user = "the user"): string {
  return joined(howItRuns(texts, each, user));
}

export function inWords(texts: Texts, each: Schedule, you = "you", user = "the user"): string {
  return joined([...howItRuns(texts, each, user), each.wakes ? texts.render("schedule_does_posts", { name: each.name }) : texts.render("schedule_does_never_wakes", { you })]);
}
