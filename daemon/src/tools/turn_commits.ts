import { shoreLog } from "../log.ts";
import { noteFootprint, type TurnScope } from "../storage/footprints.ts";
import { CharacterWorkspace } from "./character_workspace.ts";
import { GIT_SAFETY_FLAGS } from "./workspace.ts";
import type { WorkspaceTurns } from "./workspace_turns.ts";

export interface TurnCommit {
  repo: string;
  ref: string;
  from: string;
  to: string;
}

export interface CommitsUndone {
  undone: TurnCommit[];
  pushed: TurnCommit[];
  moved: TurnCommit[];
}

const REMOTE = "refs/remotes/";
const ABSENT = "0".repeat(40);
const REFLOG_LINE = /^([^\t]+)\t(refs\/[^\t]+)\t([^\t]+)\t([^\t]+)$/;

const REFLOGS = String.raw`since=$1; shift
for root in "$@"; do
  [ -d "$root" ] && find "$root" -maxdepth 5 \( -name node_modules -o -name .cache -o -name .npm -o -name .bun -o -name .cargo -o -name .rustup \) -prune -o -name .git -print 2>/dev/null
done | sort -u | while IFS= read -r dotgit; do
  repo=$(dirname "$dotgit")
  gitdir=$(git -c safe.directory='*' -C "$repo" rev-parse --absolute-git-dir 2>/dev/null) || continue
  [ -d "$gitdir/logs/refs" ] || continue
  find "$gitdir/logs/refs" -type f 2>/dev/null | while IFS= read -r log; do
    awk -F '\t' -v since="$since" -v repo="$repo" -v skip="$gitdir/logs/" -v file="$log" 'BEGIN { ref = substr(file, length(skip) + 1) } { n = split($1, f, " "); if (n >= 4 && f[n - 1] + 0 >= since) print repo "\t" ref "\t" f[1] "\t" f[2] }' "$log"
  done
done`;

function accessOf(turns: WorkspaceTurns): CharacterWorkspace {
  return turns.character ?? new CharacterWorkspace(turns.workspace);
}

async function roots(turns: WorkspaceTurns): Promise<string[]> {
  const home = turns.character === undefined ? undefined : (await turns.character.user())?.home;
  return home === undefined ? [turns.workspace] : [turns.workspace, home];
}

export async function commitsSince(turns: WorkspaceTurns, sinceMs: number): Promise<TurnCommit[]> {
  const output = await accessOf(turns).run("sh", ["-c", REFLOGS, "sh", String(Math.floor(sinceMs / 1000)), ...await roots(turns)]);
  if (output.code !== 0) throw new Error(`reading git reflogs failed: ${output.stderr.trim()}`);
  const moved = new Map<string, TurnCommit>();
  for (const line of output.stdout.split("\n")) {
    const found = REFLOG_LINE.exec(line);
    if (found === null) continue;
    const [, repo = "", ref = "", from = "", to = ""] = found;
    const key = `${repo}\t${ref}`;
    const seen = moved.get(key);
    moved.set(key, { repo, ref, from: seen?.from ?? from, to });
  }
  return [...moved.values()].filter((commit) => commit.from !== commit.to);
}

export async function noteTurnCommits(turns: WorkspaceTurns, data: string, scope: TurnScope, sinceMs: number): Promise<void> {
  try {
    for (const commit of await commitsSince(turns, sinceMs)) noteFootprint(data, scope, "commit", JSON.stringify(commit));
  } catch (error) {
    shoreLog.warn(`shore: could not note the git commits a turn in ${scope.character}'s "${scope.thread}" made, so purging it leaves them: ${String(error)}`);
  }
}

export function parseCommit(value: string): TurnCommit | undefined {
  try {
    const parsed = JSON.parse(value) as Partial<TurnCommit>;
    return typeof parsed.repo === "string" && typeof parsed.ref === "string" && typeof parsed.from === "string" && typeof parsed.to === "string"
      ? { repo: parsed.repo, ref: parsed.ref, from: parsed.from, to: parsed.to } : undefined;
  } catch {
    return undefined;
  }
}

async function git(access: CharacterWorkspace, repo: string, args: readonly string[]): Promise<string | undefined> {
  const output = await access.run("git", [...GIT_SAFETY_FLAGS, "-c", "safe.directory=*", "-C", repo, ...args]);
  return output.code === 0 ? output.stdout.trim() : undefined;
}

interface DryRun {
  putBack: ReadonlySet<TurnCommit>;
  stands: Map<string, string>;
}

async function undoOne(access: CharacterWorkspace, commit: TurnCommit, earlier: readonly TurnCommit[], dryRun: DryRun | undefined): Promise<boolean> {
  const { repo, ref, from, to } = commit;
  const branch = `${repo}\t${ref}`;
  const at = dryRun?.stands.get(branch) ?? await git(access, repo, ["rev-parse", "--verify", "--quiet", ref]);
  if ([commit, ...earlier].some((each) => each.repo === repo && each.ref === ref && each.from === at)) return true;
  if (at !== to) return false;
  const current = await git(access, repo, ["symbolic-ref", "--quiet", "HEAD"]);
  if (dryRun !== undefined) {
    const possible = current === ref
      ? dryRun.putBack.has(commit) || await git(access, repo, ["read-tree", "--dry-run", "-m", "-u", "HEAD", from]) !== undefined
      : from === ABSENT || await git(access, repo, ["cat-file", "-e", from]) !== undefined;
    if (possible) dryRun.stands.set(branch, from);
    return possible;
  }
  if (current === ref) return await git(access, repo, ["reset", "--keep", "--quiet", from]) !== undefined;
  return await git(access, repo, ["update-ref", "-m", "shore: purged a turn", ref, from, to]) !== undefined;
}

export async function undoCommits(turns: WorkspaceTurns, commits: readonly TurnCommit[], preview?: { putBack: ReadonlySet<TurnCommit> }): Promise<CommitsUndone> {
  const access = accessOf(turns);
  const dryRun = preview === undefined ? undefined : { putBack: preview.putBack, stands: new Map<string, string>() };
  const done: CommitsUndone = { undone: [], pushed: [], moved: [] };
  for (const [index, commit] of [...commits.entries()].reverse()) {
    if (commit.ref.startsWith(REMOTE)) done.pushed.push(commit);
    else if (await undoOne(access, commit, commits.slice(0, index), dryRun)) done.undone.push(commit);
    else done.moved.push(commit);
  }
  if (dryRun !== undefined) return done;
  for (const repo of new Set(done.undone.map((commit) => commit.repo))) {
    const refs = done.undone.filter((commit) => commit.repo === repo).map((commit) => commit.ref);
    await git(access, repo, ["reflog", "expire", "--expire=never", "--expire-unreachable=now", "HEAD", ...new Set(refs)]);
    await git(access, repo, ["-c", "gc.autoDetach=false", "gc", "--prune=now", "--quiet"]);
    await git(access, repo, ["lfs", "prune"]);
  }
  return done;
}
