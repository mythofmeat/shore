import { characterDataDir } from "../config/dirs.ts";
import type { ThreadPromptPart } from "../config/app.ts";
import type { Texts, TextValues } from "../texts/texts.ts";
import { readReminders, upcoming, type ReminderFailure } from "./reminders.ts";
import { formatWallClock } from "./wall_clock.ts";
import { readProjects, type ProjectRecord } from "./projects.ts";
import { readThreadsIndexIn, threadActivityNow, type ThreadRecord } from "./threads.ts";

export const OVERVIEW_THREADS = 15;

export const OVERVIEW_REMINDERS = 12;

const LINE_CHARS = 90;

export interface OverviewThread {
  id: string;
  label?: string;
  project?: string;
  at?: string;
}

export interface OverviewProject {
  id: string;
  name: string;
  folder?: string;
  threads: number;
  newest?: OverviewThread;
}

export interface OverviewReminder {
  id: number;
  at: string;
  every?: string;
  project?: string;
  note: string;
  failed?: ReminderFailure;
  wake_failed?: ReminderFailure;
}

export interface OverviewHere {
  id: string;
  label?: string;
  project?: { id: string; name: string; instructions?: string; files: string[] };
}

export interface Overview {
  written: string;
  here: OverviewHere;
  pinned: OverviewThread[];
  projects: OverviewProject[];
  threads: OverviewThread[];
  more_threads: number;
  reminders: OverviewReminder[];
  more_reminders: number;
}

function lastActive(data: string, character: string, record: ThreadRecord): string {
  return threadActivityNow(data, character, record.id).last_active ?? record.created_at;
}

function listed(record: ThreadRecord, at: string, projects: ReadonlyMap<string, ProjectRecord>): OverviewThread {
  const project = record.project === undefined ? undefined : projects.get(record.project)?.name;
  return {
    id: record.id,
    ...(record.label === undefined ? {} : { label: record.label }),
    ...(project === undefined ? {} : { project }),
    at,
  };
}

function newestFirst(a: { at?: string }, b: { at?: string }): number {
  return Date.parse(b.at ?? "") - Date.parse(a.at ?? "");
}

function hereOf(record: ThreadRecord | undefined, id: string, projects: ReadonlyMap<string, ProjectRecord>): OverviewHere {
  const project = record?.project === undefined ? undefined : projects.get(record.project);
  return {
    id,
    ...(record?.label === undefined ? {} : { label: record.label }),
    ...(project === undefined ? {} : {
      project: {
        id: project.id,
        name: project.name,
        ...(project.instructions === undefined ? {} : { instructions: project.instructions }),
        files: project.files ?? [],
      },
    }),
  };
}

export async function overviewOf(data: string, character: string, thread: string, now: number): Promise<Overview> {
  const index = await readThreadsIndexIn(characterDataDir(data, character));
  const projectList = readProjects(data, character).projects;
  const projects = new Map(projectList.map((project) => [project.id, project]));
  const records = (index?.threads ?? []).filter((record) => record.archived === undefined);
  const visible = records.filter((record) => record.quiet !== true && record.id !== thread);
  const times = new Map(visible.map((record) => [record.id, lastActive(data, character, record)]));
  const at = (record: ThreadRecord): string => times.get(record.id) ?? record.created_at;
  const pinned = visible.filter((record) => record.pinned !== undefined).sort((a, b) => Date.parse(a.pinned ?? "") - Date.parse(b.pinned ?? "")).map((record) => listed(record, at(record), projects));
  const loose = visible.filter((record) => record.pinned === undefined && record.project === undefined).map((record) => listed(record, at(record), projects)).sort(newestFirst);
  const live = projectList.filter((project) => project.archived === undefined).map((project): { at: string; view: OverviewProject } => {
    const inside = visible.filter((record) => record.project === project.id).map((record) => listed(record, at(record), projects)).sort(newestFirst);
    const newest = inside[0];
    return { at: newest?.at ?? project.created_at, view: { id: project.id, name: project.name, ...(project.folder === undefined ? {} : { folder: project.folder }), threads: inside.length, ...(newest === undefined ? {} : { newest }) } };
  }).sort(newestFirst).map(({ view }) => view);
  const reminders = upcoming(readReminders(data, character)).map((reminder): OverviewReminder => {
    const project = reminder.project === undefined ? undefined : projects.get(reminder.project)?.name;
    return {
      id: reminder.id,
      at: reminder.at,
      ...(reminder.every === undefined ? {} : { every: reminder.every }),
      ...(project === undefined ? {} : { project }),
      note: reminder.note,
      ...(reminder.failed === undefined ? {} : { failed: reminder.failed }),
      ...(reminder.waking?.failed === undefined ? {} : { wake_failed: reminder.waking.failed }),
    };
  });
  return {
    written: new Date(now).toISOString(),
    here: hereOf(records.find((record) => record.id === thread), thread, projects),
    pinned,
    projects: live,
    threads: loose.slice(0, OVERVIEW_THREADS),
    more_threads: Math.max(0, loose.length - OVERVIEW_THREADS),
    reminders: reminders.slice(0, OVERVIEW_REMINDERS),
    more_reminders: Math.max(0, reminders.length - OVERVIEW_REMINDERS),
  };
}

export function isOverview(raw: unknown): raw is Overview {
  if (typeof raw !== "object" || raw === null) return false;
  const value = raw as Partial<Overview>;
  return typeof value.written === "string" && typeof value.here?.id === "string" && Array.isArray(value.pinned) && Array.isArray(value.projects) && Array.isArray(value.threads) && Array.isArray(value.reminders);
}

function when(texts: Texts, iso: string | undefined, timeZone: string): string | undefined {
  const at = Date.parse(iso ?? "");
  return Number.isNaN(at) ? undefined : formatWallClock(texts, at, timeZone);
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= LINE_CHARS ? flat : `${chars.slice(0, LINE_CHARS - 1).join("").trimEnd()}…`;
}

function threadRow(texts: Texts, thread: OverviewThread, timeZone: string): string | undefined {
  return texts.render("thread_row", { thread: thread.id, label: thread.label, project: thread.project, when: when(texts, thread.at, timeZone) });
}

function rows(parts: readonly (string | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => part !== undefined && part.trim() !== "");
  return kept.length === 0 ? undefined : kept.join("\n");
}

function overviewValues(texts: Texts, part: ThreadPromptPart, overview: Overview, user: string, timeZone: string): TextValues {
  const more = (count: number) => count === 0 ? undefined : texts.render("rows_left_out", { count: String(count) });
  const written = when(texts, overview.written, timeZone);
  switch (part) {
    case "current_thread": return { thread: overview.here.id, label: overview.here.label, project: overview.here.project?.name };
    case "pinned_threads": return { user, written, threads: rows(overview.pinned.map((thread) => threadRow(texts, thread, timeZone))) };
    case "recent_threads": return { written, threads: rows([...overview.threads.map((thread) => threadRow(texts, thread, timeZone)), more(overview.more_threads)]) };
    case "project_list": return { written, projects: rows(overview.projects.map((project) => texts.render("project_row", {
      name: project.name,
      folder: project.folder,
      count: String(project.threads),
      one: project.threads === 1 ? "yes" : undefined,
      newest: project.newest === undefined ? undefined : project.newest.label ?? project.newest.id,
      when: when(texts, project.newest?.at, timeZone),
    }))) };
    case "reminders": return { written, reminders: rows([...overview.reminders.map((reminder) => texts.render("reminder_row", {
      id: String(reminder.id),
      when: when(texts, reminder.at, timeZone),
      every: reminder.every,
      project: reminder.project,
      note: oneLine(reminder.note),
      failed: reminder.failed === undefined ? undefined : oneLine(reminder.failed.text),
      failed_at: when(texts, reminder.failed?.at, timeZone),
      wake_failed: reminder.wake_failed === undefined ? undefined : oneLine(reminder.wake_failed.text),
      wake_failed_at: when(texts, reminder.wake_failed?.at, timeZone),
    })), more(overview.more_reminders)]) };
  }
}

export function renderOverviewPart(texts: Texts, part: ThreadPromptPart, overview: Overview, user: string, timeZone: string): string | undefined {
  return texts.render(part, overviewValues(texts, part, overview, user, timeZone))?.trim();
}
