import { basename, dirname, resolve } from "node:path";

import { parseDayWindow } from "../config/app.ts";
import { ConfigDuration } from "../config/duration.ts";
import { isValidThreadId } from "../engine/threads.ts";
import type { Texts } from "../texts/texts.ts";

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

export type FileRead =
  | { kind: "none" }
  | { kind: "problem"; file: string; name: string; problem: string }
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
  if ((settings["every"] === undefined) === (settings["at"] === undefined)) throw new Problem(texts.always("schedule_file_one_when"));
  const everyMs = length(texts, settings, "every");
  if (everyMs !== undefined) {
    if (everyMs < MINUTE_MS) throw new Problem(texts.always("schedule_file_every_short"));
    return { kind: "every", everyMs };
  }
  const value = settings["at"];
  const wrong = new Problem(texts.always("schedule_file_at", { value: shown(value) }));
  const match = typeof value === "string" ? AT.exec(value.trim()) : null;
  if (match === null) throw wrong;
  const [, days, hour, minute] = match;
  if (Number(hour) > 23 || Number(minute) > 59) throw wrong;
  const named = (days ?? "").split(/[\s,]+/).filter((day) => day !== "").map((day) => WEEKDAYS.indexOf(day.slice(0, 3).toLowerCase()));
  if (named.includes(-1)) throw wrong;
  const week = WEEKDAYS.map((_day, weekday) => weekday);
  return { kind: "at", weekdays: named.length === 0 ? week : week.filter((weekday) => named.includes(weekday)), minute: Number(hour) * 60 + Number(minute) };
}

function oneLine(texts: Texts, settings: Record<string, unknown>, setting: string): string | undefined {
  const value = settings[setting];
  if (value === undefined) return undefined;
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || text.trim() === "") throw new Problem(texts.always("schedule_file_value", { setting }));
  return text.trim();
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
  const thread = oneLine(texts, settings, "thread");
  if (thread !== undefined && !wakes) throw new Problem(texts.always("schedule_file_thread_no_wake"));
  if (thread !== undefined && !isValidThreadId(thread)) throw new Problem(texts.always("schedule_file_thread_id", { thread }));
  const limitMs = length(texts, settings, "limit");
  if (limitMs !== undefined && !wakes) throw new Problem(texts.always("schedule_file_limit_no_wake"));
  if (limitMs !== undefined && limitMs < MINUTE_MS) throw new Problem(texts.always("schedule_file_limit_short"));
  const cooldownMs = length(texts, settings, "cooldown");
  const between = settings["between"] === undefined ? undefined : parseDayWindow(typeof settings["between"] === "string" ? settings["between"] : "");
  if (settings["between"] !== undefined && between === undefined) throw new Problem(texts.always("schedule_file_between", { value: shown(settings["between"]) }));
  return { name, file, folder: dirname(file), when: timed, wakes, text, check: typeof check === "string" ? check.trim() : undefined, thread, limitMs, cooldownMs, between };
}

export function readScheduleFile(texts: Texts, file: string, content: string, fallbackName: string = nameFromPath(file)): FileRead {
  const parts = frontmatterOf(content);
  if (parts === undefined) return { kind: "none" };
  const problem = (said: string, name = fallbackName): FileRead => ({ kind: "problem", file, name, problem: said });
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(parts.yaml);
  } catch (error) {
    if (!/^scheduled:/m.test(parts.yaml)) return { kind: "none" };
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
