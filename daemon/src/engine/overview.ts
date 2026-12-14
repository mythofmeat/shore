import { characterDataDir } from "../config/dirs.ts";
import type { Texts } from "../texts/texts.ts";
import { readAlarms, upcoming, type AlarmFailure } from "./alarms.ts";
import { formatWallClock } from "./wall_clock.ts";
import { readProjects, type ProjectRecord } from "./projects.ts";
import { readThreadsIndexIn, threadActivityNow, type ThreadRecord } from "./threads.ts";

export const OVERVIEW_THREADS = 15;

export const OVERVIEW_ALARMS = 12;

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

export interface OverviewAlarm {
  id: number;
  at: string;
  every?: string;
  project?: string;
  note: string;
  failed?: AlarmFailure;
  wake_failed?: AlarmFailure;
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
  alarms: OverviewAlarm[];
  more_alarms: number;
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
  const alarms = upcoming(readAlarms(data, character)).map((alarm): OverviewAlarm => {
    const project = alarm.project === undefined ? undefined : projects.get(alarm.project)?.name;
    return {
      id: alarm.id,
      at: alarm.at,
      ...(alarm.every === undefined ? {} : { every: alarm.every }),
      ...(project === undefined ? {} : { project }),
      note: alarm.note,
      ...(alarm.failed === undefined ? {} : { failed: alarm.failed }),
      ...(alarm.waking?.failed === undefined ? {} : { wake_failed: alarm.waking.failed }),
    };
  });
  return {
    written: new Date(now).toISOString(),
    here: hereOf(records.find((record) => record.id === thread), thread, projects),
    pinned,
    projects: live,
    threads: loose.slice(0, OVERVIEW_THREADS),
    more_threads: Math.max(0, loose.length - OVERVIEW_THREADS),
    alarms: alarms.slice(0, OVERVIEW_ALARMS),
    more_alarms: Math.max(0, alarms.length - OVERVIEW_ALARMS),
  };
}

export function isOverview(raw: unknown): raw is Overview {
  if (typeof raw !== "object" || raw === null) return false;
  const value = raw as Partial<Overview>;
  return typeof value.written === "string" && typeof value.here?.id === "string" && Array.isArray(value.pinned) && Array.isArray(value.projects) && Array.isArray(value.threads) && Array.isArray(value.alarms);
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
  return texts.render("overview_thread", { thread: thread.id, label: thread.label, project: thread.project, when: when(texts, thread.at, timeZone) });
}

function rows(parts: readonly (string | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => part !== undefined && part.trim() !== "");
  return kept.length === 0 ? undefined : kept.join("\n");
}

export function renderOverview(texts: Texts, overview: Overview, user: string, timeZone: string): string | undefined {
  const more = (count: number) => count === 0 ? undefined : texts.render("overview_more", { count: String(count) });
  return texts.render("overview", {
    user,
    thread: overview.here.id,
    label: overview.here.label,
    project: overview.here.project?.name,
    written: when(texts, overview.written, timeZone),
    pinned: rows(overview.pinned.map((thread) => threadRow(texts, thread, timeZone))),
    projects: rows(overview.projects.map((project) => texts.render("overview_project", {
      name: project.name,
      folder: project.folder,
      count: String(project.threads),
      one: project.threads === 1 ? "yes" : undefined,
      newest: project.newest === undefined ? undefined : project.newest.label ?? project.newest.id,
      when: when(texts, project.newest?.at, timeZone),
    }))),
    threads: rows([...overview.threads.map((thread) => threadRow(texts, thread, timeZone)), more(overview.more_threads)]),
    alarms: rows([...overview.alarms.map((alarm) => texts.render("overview_alarm", {
      id: String(alarm.id),
      when: when(texts, alarm.at, timeZone),
      every: alarm.every,
      project: alarm.project,
      note: oneLine(alarm.note),
      failed: alarm.failed === undefined ? undefined : oneLine(alarm.failed.text),
      failed_at: when(texts, alarm.failed?.at, timeZone),
      wake_failed: alarm.wake_failed === undefined ? undefined : oneLine(alarm.wake_failed.text),
      wake_failed_at: when(texts, alarm.wake_failed?.at, timeZone),
    })), more(overview.more_alarms)]),
  })?.trim();
}
