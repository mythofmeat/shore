// Finds the files that carry a schedule, and settles which file has which name.
import { join, relative, resolve, sep } from "node:path";

import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { GIT_SAFETY_FLAGS } from "../tools/workspace.ts";
import type { FileRead as FileContent } from "../tools/workspace_ops.ts";
import { addressed, type Addressed } from "./asked_list.ts";
import { nameFromPath, readScheduleFile, type FileRead, type Schedule, type Speaks } from "./schedule_file.ts";

const GIT = [...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-c", "core.quotePath=false"];
const MARK = /^scheduled:/m;
/** How long the look in one folder may take. A message and the end of a reply wait for a look, so a folder that hangs must not hold them. */
export const LOOK_LIMIT_MS = 10_000;

// Outside a repository: every markdown file that is in no hidden folder and in no repository inside.
const WALK = ["-mindepth", "1", "(", "-name", ".*", "-prune", ")", "-o", "(", "-type", "d", "-exec", "test", "-e", "{}/.git", ";", "-prune", ")", "-o", "(", "-type", "f", "-name", "*.md", "-print0", ")"];

/** The markdown files of a folder that could carry a schedule, or why Shore can't look in it. `partial` when the walk
 * said it couldn't reach everything: then a file that isn't among them may be there all the same. */
export type Looked = { how: "git" | "walk"; files: string[]; partial: boolean } | { cant: string };

const names = (out: string): string[] => out.split("\0").filter((path) => path !== "").map((path) => path.replace(/^\.\//, "")).sort();

const lastLine = (text: string): string => text.trim().split("\n").at(-1)?.trim() ?? "";

/** Why something couldn't be read, in a few words that follow "Shore can't read it" or stand in brackets after it. */
export function whyNot(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "";
  const said = typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);
  if (/^E(ACCES|PERM)$/u.test(code) || /\bE(ACCES|PERM)\b/u.test(said)) return "permission denied";
  // What the system says of it, without the name of the call and the path: "EIO: i/o error, read" is "i/o error".
  return /^E[A-Z]+: ([^,\n]+)/u.exec(said)?.[1] ?? said.replace(/\n[\s\S]*$/u, "");
}

const isGone = (read: FileContent): boolean => "error" in read && (read.error.code === "ENOENT" || read.error.code === "ENOTDIR" || /\bENO(ENT|TDIR)\b/u.test(read.error.message));

// The markdown files in a folder that could carry a schedule.
// In a repository: the files git doesn't ignore that have a line beginning `scheduled:`. A repository or worktree inside is left out.
// What git or the walk can't open is not among them and is no reason to give the folder up: a schedule last read from such a file
// is asked after by name in `scan`.
export async function lookIn(workspace: CharacterWorkspace, folder: string, signal?: AbortSignal): Promise<Looked> {
  if (await workspace.call("entries", { path: folder }, signal) === null) return { cant: "there is no such folder" };
  const inside = await workspace.run("git", [...GIT, "-C", folder, "rev-parse", "--is-inside-work-tree"], { signal }).catch(() => undefined);
  signal?.throwIfAborted();
  if (inside?.code === 0 && inside.stdout.trim() === "true") {
    const listed = await workspace.run("git", [...GIT, "-C", folder, "grep", "--untracked", "-l", "-z", "-I", "-e", "^scheduled:", "--", "*.md"], { signal });
    // The files a broken repository ignores can't be told from the rest, so the walk is no stand-in for git here.
    if (listed.code !== 0 && listed.code !== 1) return { cant: `git couldn't list its files: ${lastLine(listed.stderr)}` };
    return { how: "git", files: names(listed.stdout), partial: false };
  }
  // The walk lists what it can reach, and says with its exit status that there was something it couldn't.
  const walked = await workspace.run("find", [".", ...WALK], { cwd: folder, signal });
  return { how: "walk", files: names(walked.stdout), partial: walked.code !== 0 };
}

export interface Problem {
  file: string;
  name: string;
  problem: string;
  /** Set for a folder Shore can't look in: `file` is the folder, and `problem` is a sentence that names it. */
  folder?: true;
  /** What the sentence is made of, when it speaks of her. The Wakes page writes it again from this, of her by name. */
  made?: Speaks;
}

const TO_HER: Addressed = addressed({});

/** A problem's sentence, to her or of her. */
export function problemInWords(made: Speaks, her: Addressed = TO_HER): string {
  switch (made.of) {
    case "shut": return `Shore can't look in ${folderInWords(made.folder, her.your)}: ${made.why}.`;
    case "unread": return made.folder === undefined ? `Shore can't read it (${made.why}).` : `Shore can't look in ${folderInWords(made.folder, her.your)} (${made.why}).`;
    case "no bash": return `Its \`check\` can't run, because ${her.youDont} have the bash tool.`;
  }
}

/** A folder Shore couldn't look in, and why. `slow` when the look ran out of time. */
export interface Shut {
  folder: string;
  why: string;
  slow: boolean;
}

/** A folder as it is named to her, or of her to the user: her workspace is shown as no path at all. */
export const folderInWords = (folder: string, your = "your"): string => folder === "" ? `${your} workspace` : folder;

/** What is said of a folder Shore can't look in, in the list and to her. */
export function shutInWords(each: Pick<Shut, "folder" | "why">): string {
  return problemInWords({ of: "shut", folder: each.folder, why: each.why });
}

function unreadProblem(each: Pick<Unread, "why" | "folder">): Pick<Problem, "problem" | "made"> {
  const made: Speaks = { of: "unread", why: each.why, ...(each.folder === undefined ? {} : { folder: each.folder }) };
  return { problem: problemInWords(made), made };
}

/** A file that had a name at the last look and that Shore can't read now. What it held stands as it was last read. */
export interface Unread {
  /** The name it holds, in small letters, as Shore keeps names. */
  name: string;
  file: string;
  why: string;
  /** The folder Shore couldn't look in, when that is why. */
  folder?: string;
}

/** What Shore has from the look before. */
export interface Known {
  /** Which file has which name. */
  holders: Readonly<Record<string, string>>;
  /** Each schedule as it was last read, by its name in small letters. */
  last: Readonly<Record<string, Schedule>>;
  /** Folders not to look in this time, each with why Shore couldn't the last time: the ones that ran out of time, when a message or the end of a reply looks. */
  skip?: ReadonlyMap<string, string>;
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
      if (claim.read.kind === "problem") settled.problems.push({ file: claim.file, name: claim.name, problem: claim.read.problem, ...(claim.read.made === undefined ? {} : { made: claim.read.made }) });
      else if (claim.read.kind === "schedule" && claim === holder) settled.schedules.push(claim.read.schedule);
      else settled.problems.push({ file: claim.file, name: claim.name, problem: `\`${claim.name}\` is already the name of \`${holder.file}\`, which keeps it. Give this one another \`name\`.` });
    }
  }
  return settled;
}

export interface Scan extends Settled {
  folders: Shut[];
  looked: number;
  /** Every file that was read as a schedule or as a mistaken one, as it was: what the record of changes keeps. */
  files: { file: string; content: string }[];
  /** What couldn't be read and stands as it was. */
  unread: Unread[];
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

const seconds = (ms: number): string => `${String(ms / 1000)} ${ms === 1000 ? "second" : "seconds"}`;

type Read = { path: string; content: FileContent };

const UNANSWERED: FileContent = { error: { message: "it couldn't be read" } };

// One look at every folder: the workspace first, then the folders the user listed.
// What Shore can't read, it treats as unchanged. A folder it can't look in, or a file it can't open, takes no schedule away:
// each one last read there stands as it was and waits, and keeps its name. Only a file that is gone, or that is there
// and is no schedule any more, ends its schedule.
export async function scan(workspace: CharacterWorkspace, folders: readonly string[], known: Known, limitMs = LOOK_LIMIT_MS): Promise<Scan> {
  const shownFrom = resolve(workspace.dir);
  const shown = (path: string): string => relative(shownFrom, path).startsWith("..") ? path : relative(shownFrom, path);
  const roots = [...new Set(folders.map((each) => resolve(shownFrom, each)))];
  // Every folder is looked in at the same time and has the whole limit to itself, so one that hangs keeps no other waiting.
  const late = (error: unknown): boolean => error instanceof DOMException && error.name === "TimeoutError";
  const tooLong = `it took longer than ${seconds(limitMs)}`;
  const looks = await Promise.all(roots.map(async (root): Promise<{ root: string; files: Read[]; partial: boolean } | { root: string; cant: string; slow: boolean }> => {
    const before = known.skip?.get(shown(root));
    if (before !== undefined) return { root, cant: before, slow: true };
    try {
      return await within(limitMs, async (signal) => {
        const looked = await lookIn(workspace, root, signal);
        if ("cant" in looked) return { root, cant: looked.cant, slow: false };
        const paths = looked.files.map((file) => join(root, file));
        const contents = paths.length === 0 ? [] : await workspace.call("readFiles", { paths }, signal);
        return { root, partial: looked.partial, files: paths.map((path, index) => ({ path, content: contents[index] ?? UNANSWERED })) };
      });
    } catch (error) {
      return { root, cant: late(error) ? tooLong : whyNot(error), slow: late(error) };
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
    bad.push({ folder: shown(look.root), why: look.cant, slow: look.slow });
  }

  // Every file that had a name at the last look and wasn't read now: is it gone, or could Shore not read it?
  const unread: Unread[] = [];
  const asked: { name: string; file: string; path: string; sure: boolean }[] = [];
  for (const [name, file] of Object.entries(known.holders)) {
    const path = resolve(shownFrom, file);
    const content = read.get(path);
    if (content !== undefined) {
      if (!("data" in content) && !isGone(content)) unread.push({ name, file, why: whyNot(content.error) });
      continue;
    }
    const around = roots.filter((root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`));
    const looked = around.filter((root) => !cant.has(root));
    // A folder that was looked in and didn't list it: it is asked after by name. `sure` when a listing that reached everything left it out.
    if (looked.length > 0) asked.push({ name, file, path, sure: looked.some((root) => whole.has(root)) });
    else if (around[0] !== undefined) unread.push({ name, file, why: cant.get(around[0]) ?? "", folder: shown(around[0]) });
    // In no folder that is looked in any more: the user took its folder off their list, and it is over.
  }
  if (asked.length > 0) {
    const answers = await within(limitMs, async (signal) => await workspace.call("readFiles", { paths: asked.map((each) => each.path) }, signal))
      .catch((error: unknown): FileContent[] => asked.map(() => ({ error: { message: late(error) ? tooLong : whyNot(error) } })));
    asked.forEach((each, index) => {
      const content = answers[index] ?? UNANSWERED;
      if ("data" in content) {
        // Readable and left out by a whole listing: git ignores it now, it is inside a repository of its own, or its `scheduled` is gone.
        // Each ends it. A walk that didn't reach everything proves nothing by leaving it out, so there it counts as listed.
        if (!each.sure) read.set(each.path, content);
        return;
      }
      if (!isGone(content)) unread.push({ name: each.name, file: each.file, why: whyNot(content.error) });
    });
  }

  const files: Scan["files"] = [];
  const reads: FileRead[] = [];
  for (const [path, each] of read) {
    if (!("data" in each)) continue;
    const content = Buffer.from(each.data, "base64").toString("utf8");
    if (!MARK.test(content)) continue;
    files.push({ file: shown(path), content });
    reads.push(readScheduleFile(shown(path), content, nameFromPath(path)));
  }
  for (const each of unread) {
    const kept = known.last[each.name];
    reads.push(kept !== undefined
      ? { kind: "schedule", schedule: kept }
      : { kind: "problem", file: each.file, name: each.name, ...unreadProblem(each) });
  }
  return { ...settle(reads, known.holders), folders: bad, looked: read.size, files, unread };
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
