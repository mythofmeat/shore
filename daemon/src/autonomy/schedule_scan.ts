// Finds the files that carry a schedule, and settles which file has which name.
import { join, relative, resolve } from "node:path";

import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { GIT_SAFETY_FLAGS } from "../tools/workspace.ts";
import { nameFromPath, readScheduleFile, type FileRead, type Schedule } from "./schedule_file.ts";

const GIT = [...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-c", "core.quotePath=false"];
const MARK = /^scheduled:/m;
/** How long one look at her files may take. A message and the end of a reply wait for a look, so a folder that hangs must not hold them. */
export const LOOK_LIMIT_MS = 10_000;

// Outside a repository: every markdown file that is in no hidden folder and in no repository inside.
const WALK = ["-mindepth", "1", "(", "-name", ".*", "-prune", ")", "-o", "(", "-type", "d", "-exec", "test", "-e", "{}/.git", ";", "-prune", ")", "-o", "(", "-type", "f", "-name", "*.md", "-print0", ")"];

export type Looked = { how: "git" | "walk"; files: string[] } | { problem: string };

const names = (out: string): string[] => out.split("\0").filter((path) => path !== "").map((path) => path.replace(/^\.\//, "")).sort();

// The markdown files in a folder that could carry a schedule.
// In a repository: the files git doesn't ignore that have a line beginning `scheduled:`. A repository or worktree inside is left out.
export async function lookIn(workspace: CharacterWorkspace, folder: string, signal?: AbortSignal): Promise<Looked> {
  if (await workspace.call("entries", { path: folder }, signal) === null) return { problem: `\`${folder}\` isn't a folder.` };
  const inside = await workspace.run("git", [...GIT, "-C", folder, "rev-parse", "--is-inside-work-tree"], { signal }).catch(() => undefined);
  signal?.throwIfAborted();
  if (inside?.code === 0 && inside.stdout.trim() === "true") {
    const listed = await workspace.run("git", [...GIT, "-C", folder, "grep", "--untracked", "-l", "-z", "-I", "-e", "^scheduled:", "--", "*.md"], { signal });
    if (listed.code !== 0 && listed.code !== 1) return { problem: `git couldn't list the files in \`${folder}\`.` };
    return { how: "git", files: names(listed.stdout) };
  }
  const walked = await workspace.run("find", [".", ...WALK], { cwd: folder, signal });
  if (walked.code !== 0) return { problem: `Shore couldn't list the files in \`${folder}\`.` };
  return { how: "walk", files: names(walked.stdout) };
}

export interface Problem {
  file: string;
  name: string;
  problem: string;
}

export interface Settled {
  schedules: Schedule[];
  problems: Problem[];
  holders: Record<string, string>;
}

const key = (name: string): string => name.toLowerCase();

// Which file has which name. A name stays with the file that had it first while that file is
// there and still claims it, so a copy can't stop the original. Capital letters don't tell two names apart.
export function settle(reads: readonly FileRead[], holders: Readonly<Record<string, string>>): Settled {
  const claims = reads.filter((read) => read.kind !== "none").map((read) => read.kind === "schedule" ? { name: read.schedule.name, file: read.schedule.file, read } : { name: read.name, file: read.file, read });
  const settled: Settled = { schedules: [], problems: [], holders: {} };
  for (const name of [...new Set(claims.map((claim) => key(claim.name)))].sort()) {
    const claiming = claims.filter((claim) => key(claim.name) === name).sort((a, b) => a.file.localeCompare(b.file));
    const holder = claiming.find((claim) => claim.file === holders[name]) ?? claiming[0];
    if (holder === undefined) continue;
    settled.holders[name] = holder.file;
    for (const claim of claiming) {
      if (claim.read.kind === "problem") settled.problems.push({ file: claim.file, name: claim.name, problem: claim.read.problem });
      else if (claim.read.kind === "schedule" && claim === holder) settled.schedules.push(claim.read.schedule);
      else settled.problems.push({ file: claim.file, name: claim.name, problem: `\`${claim.name}\` is already the name of \`${holder.file}\`, which keeps it. Give this one another \`name\`.` });
    }
  }
  return settled;
}

export interface Scan extends Settled {
  folders: Problem[];
  looked: number;
  /** Every file that was read as a schedule or as a mistaken one, as it was: what the record of changes keeps. */
  files: { file: string; content: string }[];
}

/** Runs work with a time limit. The limit's timer is put away when the work is over, so work of a few milliseconds leaves nothing pending. */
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

// One look at every folder: the workspace first, then the folders the user listed.
export async function scan(workspace: CharacterWorkspace, folders: readonly string[], holders: Readonly<Record<string, string>>, limitMs = LOOK_LIMIT_MS): Promise<Scan> {
  return await within(limitMs, async (signal) => {
    const shownFrom = resolve(workspace.dir);
    const paths: string[] = [];
    const bad: Problem[] = [];
    for (const folder of folders.map((each) => resolve(shownFrom, each))) {
      const looked = await lookIn(workspace, folder, signal);
      if ("problem" in looked) {
        bad.push({ file: folder, name: "", problem: looked.problem });
        continue;
      }
      for (const file of looked.files) if (!paths.includes(join(folder, file))) paths.push(join(folder, file));
    }
    const contents = paths.length === 0 ? [] : await workspace.call("readFiles", { paths }, signal);
    const files: Scan["files"] = [];
    const reads = paths.flatMap((path, index): FileRead[] => {
      const read = contents[index];
      if (read === undefined || !("data" in read)) return [];
      const content = Buffer.from(read.data, "base64").toString("utf8");
      if (!MARK.test(content)) return [];
      const shown = relative(shownFrom, path).startsWith("..") ? path : relative(shownFrom, path);
      files.push({ file: shown, content });
      return [readScheduleFile(shown, content, nameFromPath(path))];
    });
    return { ...settle(reads, holders), folders: bad, looked: paths.length, files };
  });
}

export interface Pause {
  name: string;
  file: string;
  until?: number;
}

// The user's pause holds for the schedule's name and for its file, so renaming one of the two
// doesn't lift it. It ends when the user resumes it or its time comes, and at no other time.
export function paused(each: Pick<Schedule, "name" | "file">, pauses: readonly Pause[], now: number): Pause | undefined {
  return pauses.find((pause) => (pause.until === undefined || pause.until > now) && (key(pause.name) === key(each.name) || pause.file === each.file));
}

// After a look: drop the pauses whose time has come, and let each follow a schedule that moved or took a new name.
export function keptPauses(schedules: readonly Pick<Schedule, "name" | "file">[], pauses: readonly Pause[], now: number): Pause[] {
  return pauses.filter((pause) => pause.until === undefined || pause.until > now).map((pause) => {
    const follows = schedules.find((each) => key(each.name) === key(pause.name)) ?? schedules.find((each) => each.file === pause.file);
    return follows === undefined ? pause : { ...pause, name: follows.name, file: follows.file };
  });
}

/** Everything a schedule's file says apart from its name and its place: how a file that was renamed is known again. */
export function markOf(each: Schedule): string {
  return JSON.stringify([each.when, each.wakes, each.check ?? null, each.thread ?? null, each.limitMs ?? null, each.cooldownMs ?? null, each.between ?? null, each.text]);
}

// A file's name is its schedule's name unless the file gives one, so renaming the file changes the name and the place at once.
// Neither the record kept by name nor a pause kept by name and by file would follow it. One name gone and one new in the same
// look, alike in all but name and place, is that schedule under its new name. Two alike can't be told apart, and then nothing follows.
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
