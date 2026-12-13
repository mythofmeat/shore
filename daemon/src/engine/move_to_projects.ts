import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

import { characterDataDir, threadsIndexIn } from "../config/dirs.ts";
import { readDocument, writeDocument } from "../storage/documents.ts";
import { readAlarms, withNewAlarm, writeAlarms, type AlarmsIndex, type Every } from "./alarms.ts";
import { readProjects, withNewProject, writeProjects, type ProjectsIndex } from "./projects.ts";
import { archiveThread, writeThreadsIndex, type ThreadRecord, type ThreadsIndex } from "./threads.ts";

const RETIRED = "retired";

const RETIRED_FILES = ["triggers.json", "asked_wakes.json", "feed_responses.json", "push.json", "sealed.json", "wakes.jsonl"];

const OLD_FIELDS = ["purpose", "pins", "tags", "on_hold", "favorite", "locked", "feed", "schedule", "from_schedule"] as const;

type OldRecord = ThreadRecord & {
  purpose?: string;
  pins?: string[];
  tags?: string[];
  on_hold?: true;
  favorite?: string;
  locked?: true;
  feed?: true;
  schedule?: string;
  from_schedule?: string;
};

type OldIndex = Omit<ThreadsIndex, "threads"> & { wakes?: string; asked?: string; heartbeat?: string; threads: OldRecord[] };

interface OldWhen {
  kind?: unknown;
  everyMs?: unknown;
  weekdays?: unknown;
  minute?: unknown;
}

interface OldSchedule {
  name?: unknown;
  folder?: unknown;
  when?: OldWhen;
  wakes?: unknown;
  text?: unknown;
  check?: unknown;
}

interface OldAsked {
  text?: unknown;
  from?: unknown;
  at?: unknown;
}

export interface Moved {
  projects: number;
  archived: string[];
  alarms: number;
  skipped: string[];
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readDocument(path) ?? "null");
  } catch {
    return null;
  }
}

function hasOldShape(index: OldIndex): boolean {
  return index.wakes !== undefined || index.asked !== undefined || index.heartbeat !== undefined || index.threads.some((record) => OLD_FIELDS.some((field) => record[field] !== undefined));
}

function newRecord(record: OldRecord): ThreadRecord {
  const { purpose: _p, pins: _pins, tags: _t, on_hold: _h, favorite, locked: _l, feed: _f, schedule: _s, from_schedule: _fs, ...rest } = record;
  return { ...rest, ...(favorite === undefined || record.archived !== undefined ? {} : { pinned: favorite }) };
}

function uniqueName(projects: ProjectsIndex, wanted: string): string {
  const taken = (name: string) => projects.projects.some((project) => project.name.toLowerCase() === name.toLowerCase());
  if (!taken(wanted)) return wanted;
  for (let n = 2; ; n += 1) if (!taken(`${wanted} (${String(n)})`)) return `${wanted} (${String(n)})`;
}

function projectFor(projects: ProjectsIndex, record: OldRecord, now: string): { projects: ProjectsIndex; id: string } | undefined {
  const files = record.pins ?? [];
  const instructions = record.purpose?.trim() ?? "";
  if (files.length === 0 && instructions === "") return undefined;
  try {
    const made = withNewProject(projects, {
      name: uniqueName(projects, record.label ?? record.id),
      instructions,
      files,
      by: record.created_by === "character" ? "character" : "user",
      ...(record.on_hold === true || record.archived !== undefined ? { archived: now } : {}),
    }, now);
    return { projects: made.index, id: made.project.id };
  } catch {
    return undefined;
  }
}

function every(ms: number): Every | undefined {
  for (const [unit, size] of [["w", 604_800_000], ["d", 86_400_000], ["h", 3_600_000], ["m", 60_000]] as const) {
    if (ms >= size && ms % size === 0) return { count: ms / size, unit };
  }
  return undefined;
}

function scheduleAlarms(alarms: AlarmsIndex, schedule: OldSchedule, now: number): { alarms: AlarmsIndex; made: boolean } {
  const text = typeof schedule.text === "string" ? schedule.text.trim() : "";
  const check = typeof schedule.check === "string" ? schedule.check.trim() : "";
  const wakes = schedule.wakes !== false;
  const span = typeof schedule.when?.everyMs === "number" ? every(schedule.when.everyMs) : undefined;
  if (schedule.when?.kind !== "every" || span === undefined || (!wakes && check === "")) return { alarms, made: false };
  const cwd = typeof schedule.folder === "string" ? schedule.folder : undefined;
  const made = withNewAlarm(alarms, {
    at: now + span.count * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[span.unit],
    every: span,
    note: text === "" ? typeof schedule.name === "string" ? schedule.name : "schedule" : text,
    ...(check === "" ? {} : { check: wakes ? check : `${check} > /dev/null` }),
    ...(cwd === undefined ? {} : { cwd }),
    by: "character",
  }, now);
  return { alarms: made.index, made: true };
}

function askedAlarms(alarms: AlarmsIndex, asked: OldAsked, now: number): AlarmsIndex {
  const text = typeof asked.text === "string" ? asked.text.trim() : "";
  if (text === "") return alarms;
  const at = typeof asked.at === "number" ? asked.at : now;
  return withNewAlarm(alarms, {
    at,
    note: text,
    by: "character",
    ...(typeof asked.from === "string" ? { createdIn: asked.from } : {}),
  }, now).index;
}

function retire(dir: string): void {
  for (const name of RETIRED_FILES) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    renameSync(path, join(dir, RETIRED, name));
  }
}

function withSealed(index: OldIndex, dir: string): OldIndex {
  const sealed = readJson(join(dir, "sealed.json"));
  if (!Array.isArray(sealed)) return index;
  const added: OldRecord[] = [];
  for (const raw of sealed as Record<string, unknown>[]) {
    const id = raw["id"];
    if (typeof id !== "string" || index.threads.some((record) => record.id === id)) continue;
    added.push({ id, ...(typeof raw["label"] === "string" ? { label: raw["label"] } : {}), created_at: typeof raw["created_at"] === "string" ? raw["created_at"] : new Date(0).toISOString(), created_by: "character", compaction: false });
  }
  return added.length === 0 ? index : { ...index, threads: [...index.threads, ...added] };
}

export async function moveToProjects(data: string, character: string, nowMs: number = Date.now()): Promise<Moved | undefined> {
  const dir = characterDataDir(data, character);
  const raw = readJson(threadsIndexIn(dir)) as OldIndex | null;
  const schedules = readJson(join(dir, "triggers.json")) as { last?: Record<string, OldSchedule> } | null;
  const asked = readJson(join(dir, "asked_wakes.json")) as { waiting?: OldAsked[] } | null;
  const retiredOnly = RETIRED_FILES.some((name) => existsSync(join(dir, name)));
  if (raw === null || !Array.isArray(raw.threads) || (!hasOldShape(raw) && !retiredOnly)) return undefined;
  const now = new Date(nowMs).toISOString();
  writeDocument(join(dir, RETIRED, "threads.json"), `${JSON.stringify(raw, null, 2)}\n`);

  const old = withSealed(raw, dir);
  let projects = readProjects(data, character);
  const records: ThreadRecord[] = [];
  const toArchive: string[] = [];
  const logs = new Set([old.wakes, old.asked].filter((id) => id !== undefined));
  for (const record of old.threads) {
    const made = projectFor(projects, record, now);
    if (made !== undefined) projects = made.projects;
    const next = newRecord(record);
    records.push(made === undefined ? next : { ...next, project: made.id });
    const log = record.feed === true || logs.has(record.id);
    if (record.archived === undefined && record.id !== old.home && (log || (record.on_hold === true && made === undefined))) toArchive.push(record.id);
  }
  const home = records.find((record) => record.id === old.home);
  const threads = home === undefined || home.pinned !== undefined ? records : records.map((record) => record === home ? { ...record, pinned: now } : record);
  const { wakes: _wakes, asked: _asked, heartbeat: _heartbeat, threads: _threads, ...rest } = old;
  writeProjects(data, character, projects);
  await writeThreadsIndex(data, character, { ...rest, threads });

  let alarms = readAlarms(data, character);
  const skipped: string[] = [];
  let count = 0;
  for (const [name, schedule] of Object.entries(schedules?.last ?? {})) {
    const made = scheduleAlarms(alarms, schedule, nowMs);
    alarms = made.alarms;
    if (made.made) count += 1;
    else skipped.push(name);
  }
  for (const wake of asked?.waiting ?? []) {
    const before = alarms.alarms.length;
    alarms = askedAlarms(alarms, wake, nowMs);
    count += alarms.alarms.length - before;
  }
  writeAlarms(data, character, alarms);
  retire(dir);

  for (const id of toArchive) {
    try {
      await archiveThread(data, character, id);
    } catch {
      skipped.push(id);
    }
  }
  return { projects: projects.projects.length, archived: toArchive, alarms: count, skipped };
}
