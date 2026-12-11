import { join, relative, resolve } from "node:path";

import type { CharacterWorkspace } from "../tools/character_workspace.ts";
import { GIT_SAFETY_FLAGS } from "../tools/workspace.ts";
import type { Texts } from "../texts/texts.ts";
import { nameFromPath, readScheduleFile, type FileRead, type Schedule } from "./schedule_file.ts";

const GIT = [...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-c", "core.quotePath=false"];
const MARK = /^scheduled:/m;

const WALK = ["-mindepth", "1", "(", "-name", ".*", "-prune", ")", "-o", "(", "-type", "d", "-exec", "test", "-e", "{}/.git", ";", "-prune", ")", "-o", "(", "-type", "f", "-name", "*.md", "-print0", ")"];

export type Looked = { how: "git" | "walk"; files: string[] } | { problem: string };

const names = (out: string): string[] => out.split("\0").filter((path) => path !== "").map((path) => path.replace(/^\.\//, "")).sort();

export async function lookIn(workspace: CharacterWorkspace, folder: string): Promise<Looked> {
  const { texts } = workspace;
  if (await workspace.call("entries", { path: folder }) === null) return { problem: texts.always("schedule_file_not_folder", { folder }) };
  const inside = await workspace.run("git", [...GIT, "-C", folder, "rev-parse", "--is-inside-work-tree"]).catch(() => undefined);
  if (inside?.code === 0 && inside.stdout.trim() === "true") {
    const listed = await workspace.run("git", [...GIT, "-C", folder, "grep", "--untracked", "-l", "-z", "-I", "-e", "^scheduled:", "--", "*.md"]);
    if (listed.code !== 0 && listed.code !== 1) return { problem: texts.always("schedule_file_git", { folder }) };
    return { how: "git", files: names(listed.stdout) };
  }
  const walked = await workspace.run("find", [".", ...WALK], { cwd: folder });
  if (walked.code !== 0) return { problem: texts.always("schedule_file_walk", { folder }) };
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
      if (claim.read.kind === "problem") settled.problems.push({ file: claim.file, name: claim.name, problem: claim.read.problem });
      else if (claim.read.kind === "schedule" && claim === holder) settled.schedules.push(claim.read.schedule);
      else settled.problems.push({ file: claim.file, name: claim.name, problem: texts.always("schedule_file_taken", { name: claim.name, holder: holder.file }) });
    }
  }
  return settled;
}

export interface Scan extends Settled {
  folders: Problem[];
  looked: number;
}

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
    return [readScheduleFile(workspace.texts, shown, content, nameFromPath(path))];
  });
  return { ...settle(workspace.texts, reads, holders), folders: bad, looked: paths.length };
}
