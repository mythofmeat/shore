// Finds the files that carry a schedule, and settles which file has which name.
import { join, relative, resolve } from "node:path";

import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { GIT_SAFETY_FLAGS } from "../tools/workspace.ts";
import { nameFromPath, readScheduleFile, type FileRead, type Schedule } from "./schedule_file.ts";

const GIT = [...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-c", "core.quotePath=false"];
const MARK = /^scheduled:/m;

// Outside a repository: every markdown file that is in no hidden folder and in no repository inside.
const WALK = ["-mindepth", "1", "(", "-name", ".*", "-prune", ")", "-o", "(", "-type", "d", "-exec", "test", "-e", "{}/.git", ";", "-prune", ")", "-o", "(", "-type", "f", "-name", "*.md", "-print0", ")"];

export type Looked = { how: "git" | "walk"; files: string[] } | { problem: string };

const names = (out: string): string[] => out.split("\0").filter((path) => path !== "").map((path) => path.replace(/^\.\//, "")).sort();

// The markdown files in a folder that could carry a schedule.
// In a repository: the files git doesn't ignore that have a line beginning `scheduled:`. A repository or worktree inside is left out.
export async function lookIn(workspace: CharacterWorkspace, folder: string): Promise<Looked> {
  if (await workspace.call("entries", { path: folder }) === null) return { problem: `\`${folder}\` isn't a folder.` };
  const inside = await workspace.run("git", [...GIT, "-C", folder, "rev-parse", "--is-inside-work-tree"]).catch(() => undefined);
  if (inside?.code === 0 && inside.stdout.trim() === "true") {
    const listed = await workspace.run("git", [...GIT, "-C", folder, "grep", "--untracked", "-l", "-z", "-I", "-e", "^scheduled:", "--", "*.md"]);
    if (listed.code !== 0 && listed.code !== 1) return { problem: `git couldn't list the files in \`${folder}\`.` };
    return { how: "git", files: names(listed.stdout) };
  }
  const walked = await workspace.run("find", [".", ...WALK], { cwd: folder });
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
}

// One look at every folder: the workspace first, then the folders the user listed.
export async function scan(workspace: CharacterWorkspace, folders: readonly string[], holders: Readonly<Record<string, string>>): Promise<Scan> {
  const shownFrom = resolve(workspace.dir);
  const paths: string[] = [];
  const bad: Problem[] = [];
  for (const folder of folders.map((each) => resolve(shownFrom, each))) {
    const looked = await lookIn(workspace, folder);
    if ("problem" in looked) {
      bad.push({ file: folder, name: "", problem: looked.problem });
      continue;
    }
    for (const file of looked.files) if (!paths.includes(join(folder, file))) paths.push(join(folder, file));
  }
  const contents = paths.length === 0 ? [] : await workspace.call("readFiles", { paths });
  const reads = paths.flatMap((path, index): FileRead[] => {
    const read = contents[index];
    if (read === undefined || !("data" in read)) return [];
    const content = Buffer.from(read.data, "base64").toString("utf8");
    if (!MARK.test(content)) return [];
    const shown = relative(shownFrom, path).startsWith("..") ? path : relative(shownFrom, path);
    return [readScheduleFile(shown, content, nameFromPath(path))];
  });
  return { ...settle(reads, holders), folders: bad, looked: paths.length };
}
