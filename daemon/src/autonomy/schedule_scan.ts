import { join, relative, resolve, sep } from "node:path";

import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { GIT_SAFETY_FLAGS } from "../tools/workspace.ts";
import type { FileRead as FileContent } from "../tools/workspace_ops.ts";
import type { Texts } from "../texts/texts.ts";
import { addressed, type Addressed } from "./asked_list.ts";
import { list, nameFromPath, readScheduleFile, SECTION, type FileRead, type Schedule, type Speaks } from "./schedule_file.ts";

const GIT = [...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-c", "core.quotePath=false"];

const WALK = ["-mindepth", "1", "(", "-name", ".*", "-prune", ")", "-o", "(", "-type", "d", "-exec", "test", "-e", "{}/.git", ";", "-prune", ")", "-o", "(", "-type", "f", "-name", "*.md", "-print0", ")"];

export type Looked = { how: "git" | "walk"; files: string[]; partial: boolean } | { cant: string };

const names = (out: string): string[] => out.split("\0").filter((path) => path !== "").map((path) => path.replace(/^\.\//, "")).sort();

export const LOOK_LIMIT_MS = 10_000;

const lastLine = (text: string): string => text.trim().split("\n").at(-1)?.trim() ?? "";

export function whyNot(texts: Texts, error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  const said = typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);
  if (/^E(ACCES|PERM)$/u.test(code) || /\bE(ACCES|PERM)\b/u.test(said)) return texts.always("schedule_file_denied");
  return /^E[A-Z]+: ([^,\n]+)/u.exec(said)?.[1] ?? said.replace(/\n[\s\S]*$/u, "");
}

export async function lookIn(workspace: CharacterWorkspace, folder: string, signal?: AbortSignal): Promise<Looked> {
  const { texts } = workspace;
  if (await workspace.call("entries", { path: folder }, signal) === null) return { cant: texts.always("schedule_file_no_folder") };
  const inside = await workspace.run("git", [...GIT, "-C", folder, "rev-parse", "--is-inside-work-tree"], { signal }).catch(() => undefined);
  signal?.throwIfAborted();
  if (inside?.code === 0 && inside.stdout.trim() === "true") {
    const listed = await workspace.run("git", [...GIT, "-C", folder, "grep", "--untracked", "-l", "-z", "-I", "-e", "^scheduled:", "-e", "^\\[scheduled\\]", "--", "*.md"], { signal });
    if (listed.code !== 0 && listed.code !== 1) return { cant: texts.always("schedule_file_git", { error: lastLine(listed.stderr) }) };
    return { how: "git", files: names(listed.stdout), partial: false };
  }
  const walked = await workspace.run("find", [".", ...WALK], { cwd: folder, signal });
  return { how: "walk", files: names(walked.stdout), partial: walked.code !== 0 };
}

export interface Problem {
  file: string;
  name: string;
  problem: string;
  folder?: true;
  made?: Speaks;
}

const TO_HER: Addressed = addressed({});

export const folderInWords = (texts: Texts, folder: string, her: Addressed = TO_HER): string => folder === "" ? texts.always("schedule_folder_workspace", { your: her.your }) : folder;

export function problemInWords(texts: Texts, made: Speaks, her: Addressed = TO_HER): string {
  switch (made.of) {
    case "shut": return texts.always("schedule_file_cant_look", { folder: folderInWords(texts, made.folder, her), why: made.why });
    case "unread": return texts.always("schedule_file_unread", { why: made.why, folder: made.folder === undefined ? undefined : folderInWords(texts, made.folder, her) });
    case "no bash": return texts.always("schedule_file_no_bash", { you_dont: her.youDont });
  }
}

const unreadProblem = (texts: Texts, each: Pick<Unread, "why" | "folder">): Pick<Problem, "problem" | "made"> => {
  const made: Speaks = { of: "unread", why: each.why, ...(each.folder === undefined ? {} : { folder: each.folder }) };
  return { problem: problemInWords(texts, made), made };
};

export interface Settled {
  schedules: Schedule[];
  problems: Problem[];
  holders: Record<string, string>;
}

const key = (name: string): string => name.toLowerCase();

export function settle(texts: Texts, reads: readonly FileRead[], holders: Readonly<Record<string, string>>): Settled {
  const claims = reads.filter((read) => read.kind !== "none").map((read) => read.kind === "schedule" ? { name: read.schedule.name, file: read.schedule.file, read } : { name: read.name, file: read.file, read });
  const ordered = [...claims].sort((a, b) => a.file.localeCompare(b.file)).sort((a, b) => key(a.name).localeCompare(key(b.name)));
  const settled: Settled = { schedules: [], problems: [], holders: {} };
  const seen = new Set<string>();
  for (const first of ordered) {
    const name = key(first.name);
    if (seen.has(name)) continue;
    seen.add(name);
    const claiming = ordered.filter((claim) => key(claim.name) === name);
    const holder = claiming.find((claim) => claim.file === holders[name]) ?? first;
    settled.holders[name] = holder.file;
    for (const claim of claiming) {
      const others = claiming.filter((other) => other !== claim).map((other) => `\`${other.file}\``);
      if (others.length > 0) settled.problems.push({ file: claim.file, name: claim.name, problem: texts.always("schedule_file_taken", { name: claim.name, others: list(others), one: others.length === 1 ? "yes" : undefined }) });
      if (claim.read.kind === "problem") settled.problems.push({ file: claim.file, name: claim.name, problem: claim.read.problem, ...(claim.read.made === undefined ? {} : { made: claim.read.made }) });
      else if (claim.read.kind === "schedule" && others.length === 0) settled.schedules.push(claim.read.schedule);
    }
  }
  for (let lost = lostFollowers(texts, settled.schedules); lost.length > 0; lost = lostFollowers(texts, settled.schedules)) {
    settled.schedules = settled.schedules.filter((each) => lost.every((gone) => gone.file !== each.file));
    settled.problems.push(...lost);
  }
  return settled;
}

function led(follower: Schedule, all: readonly Schedule[]): Schedule | undefined {
  const { when } = follower;
  return when.kind === "follows" ? all.find((other) => key(other.name) === key(when.schedule)) : undefined;
}

function lostFollowers(texts: Texts, all: readonly Schedule[]): Problem[] {
  return all.flatMap((follower) => {
    if (follower.when.kind !== "follows") return [];
    const leader = led(follower, all);
    const named = { name: follower.when.schedule };
    let problem: string | undefined;
    if (leader === follower) problem = texts.always("schedule_file_follows_self");
    else if (leader === undefined) problem = texts.always("schedule_file_follows_lost", named);
    else {
      const seen = new Set<Schedule>();
      let at: Schedule | undefined = leader;
      while (at !== undefined && at !== follower && !seen.has(at)) {
        seen.add(at);
        at = led(at, all);
      }
      if (at === follower) problem = texts.always("schedule_file_follows_loop", named);
    }
    return problem === undefined ? [] : [{ file: follower.file, name: follower.name, problem }];
  });
}

export interface Unread {
  name: string;
  file: string;
  why: string;
  folder?: string;
}

export interface Known {
  holders: Readonly<Record<string, string>>;
  last: Readonly<Record<string, Schedule>>;
}

export interface Shut {
  folder: string;
  why: string;
}

export function shutProblem(texts: Texts, each: Shut): Problem {
  const made: Speaks = { of: "shut", folder: each.folder, why: each.why };
  return { file: each.folder, name: "", folder: true, problem: problemInWords(texts, made), made };
}

export interface Scan extends Settled {
  folders: Shut[];
  looked: number;
  unread: Unread[];
}

export async function within<T>(limitMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => { limit.abort(new DOMException("The operation timed out.", "TimeoutError")); }, limitMs);
  timer.unref();
  try {
    return await work(limit.signal);
  } finally {
    clearTimeout(timer);
  }
}

const isGone = (read: FileContent): boolean => "error" in read && (read.error.code === "ENOENT" || read.error.code === "ENOTDIR" || read.error.code === "EISDIR" || /\b(ENOENT|ENOTDIR|EISDIR)\b/u.test(read.error.message));

const late = (error: unknown): boolean => error instanceof DOMException && error.name === "TimeoutError";

type Look = { root: string; partial: boolean; files: { path: string; content: FileContent }[] } | { root: string; cant: string };

export async function scan(workspace: CharacterWorkspace, folders: readonly string[], known: Known, limitMs = LOOK_LIMIT_MS): Promise<Scan> {
  const { texts } = workspace;
  const shownFrom = resolve(workspace.dir);
  const shown = (path: string): string => relative(shownFrom, path).startsWith("..") ? path : relative(shownFrom, path);
  const tooLong = texts.always("schedule_file_slow", { seconds: String(limitMs / 1000) });
  const unanswered: FileContent = { error: { message: texts.always("schedule_file_unanswered") } };
  const why = (error: unknown): string => late(error) ? tooLong : whyNot(texts, error);
  const roots = [...new Set(folders.map((each) => resolve(shownFrom, each)))];
  const looks = await Promise.all(roots.map(async (root): Promise<Look> => {
    try {
      return await within(limitMs, async (signal) => {
        const looked = await lookIn(workspace, root, signal);
        if ("cant" in looked) return { root, cant: looked.cant };
        const paths = looked.files.map((file) => join(root, file));
        const contents = paths.length === 0 ? [] : await workspace.call("readFiles", { paths }, signal);
        return { root, partial: looked.partial, files: paths.map((path, index) => ({ path, content: contents[index] ?? unanswered })) };
      });
    } catch (error) {
      return { root, cant: why(error) };
    }
  }));
  const read = new Map<string, FileContent>();
  const cant = new Map<string, string>();
  const whole = new Set<string>();
  const bad: Shut[] = [];
  for (const look of looks) {
    if ("files" in look) {
      for (const each of look.files) if (!read.has(each.path)) read.set(each.path, each.content);
      if (!look.partial) whole.add(look.root);
      continue;
    }
    cant.set(look.root, look.cant);
    bad.push({ folder: shown(look.root), why: look.cant });
  }
  const unread: Unread[] = [];
  const asked: { name: string; file: string; path: string; sure: boolean }[] = [];
  for (const [name, file] of Object.entries(known.holders)) {
    const path = resolve(shownFrom, file);
    const content = read.get(path);
    if (content !== undefined) {
      if (!("data" in content) && !isGone(content)) unread.push({ name, file, why: whyNot(texts, content.error) });
      continue;
    }
    const around = roots.filter((root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`));
    const looked = around.filter((root) => !cant.has(root));
    if (looked.length > 0) asked.push({ name, file, path, sure: looked.some((root) => whole.has(root)) });
    else if (around[0] !== undefined) unread.push({ name, file, why: cant.get(around[0]) ?? "", folder: shown(around[0]) });
  }
  if (asked.length > 0) {
    const answers = await within(limitMs, async (signal) => await workspace.call("readFiles", { paths: asked.map((each) => each.path) }, signal))
      .catch((error: unknown): FileContent[] => asked.map(() => ({ error: { message: why(error) } })));
    asked.forEach((each, index) => {
      const content = answers[index] ?? unanswered;
      if ("data" in content) {
        if (!each.sure) read.set(each.path, content);
        return;
      }
      if (!isGone(content)) unread.push({ name: each.name, file: each.file, why: whyNot(texts, content.error) });
    });
  }
  const reads: FileRead[] = [];
  for (const [path, each] of read) {
    if (!("data" in each)) continue;
    const content = Buffer.from(each.data, "base64").toString("utf8");
    if (!SECTION.test(content)) continue;
    reads.push(readScheduleFile(texts, shown(path), content, nameFromPath(path)));
  }
  for (const each of unread) {
    const kept = known.last[each.name];
    reads.push(kept !== undefined
      ? { kind: "schedule", schedule: kept }
      : { kind: "problem", file: each.file, name: each.name, ...unreadProblem(texts, each) });
  }
  return { ...settle(texts, reads, known.holders), folders: bad, looked: read.size, unread };
}

export interface Pause {
  name: string;
  file: string;
  until?: number;
}

export function paused(each: Pick<Schedule, "name" | "file">, pauses: readonly Pause[], now: number): Pause | undefined {
  return pauses.find((pause) => (pause.until === undefined || pause.until > now) && (key(pause.name) === key(each.name) || pause.file === each.file));
}

export function keptPauses(schedules: readonly Pick<Schedule, "name" | "file">[], pauses: readonly Pause[], now: number): Pause[] {
  return pauses.filter((pause) => pause.until === undefined || pause.until > now).map((pause) => {
    const follows = schedules.find((each) => key(each.name) === key(pause.name)) ?? schedules.find((each) => each.file === pause.file);
    return follows === undefined ? pause : { ...pause, name: follows.name, file: follows.file };
  });
}

export function markOf(each: Schedule): string {
  return JSON.stringify([each.when, each.wakes, each.check ?? null, each.files, each.limitMs ?? null, each.cooldownMs ?? null, each.between ?? null, each.text]);
}

export function renamed(before: Readonly<Record<string, string>>, schedules: readonly Schedule[], holders: Readonly<Record<string, string>>): Map<string, Schedule> {
  const gone = Object.entries(before).filter(([name]) => !(name in holders));
  const fresh = schedules.filter((each) => !(key(each.name) in before));
  const moves = new Map<string, Schedule>();
  for (const [was, mark] of gone) {
    const alike = fresh.filter((each) => markOf(each) === mark);
    const is = alike[0];
    if (is !== undefined && alike.length === 1 && gone.filter(([, other]) => other === mark).length === 1) moves.set(was, is);
  }
  return moves;
}
