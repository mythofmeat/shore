import { afterEach, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { shoreLog } from "../src/log.ts";
import { footprintsOf } from "../src/storage/footprints.ts";
import { closeStorageConnections } from "../src/storage/store.ts";
import type { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { commitsSince, noteTurnCommits, parseCommit, undoCommits as undoNow, type CommitsUndone, type TurnCommit } from "../src/tools/turn_commits.ts";
import type { WorkspaceTurns } from "../src/tools/workspace_turns.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(closeStorageConnections);

const ABSENT = "0".repeat(40);
const YESTERDAY = new Date(Date.now() - 86_400_000).toISOString();

function git(repo: string, args: readonly string[], when?: string): string {
  const dated = when === undefined ? {} : { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
  return execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "-c", "init.defaultBranch=main", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, ...dated } }).trim();
}

function commit(repo: string, file: string, text: string, when?: string): string {
  writeFileSync(join(repo, file), text);
  git(repo, ["add", file], when);
  git(repo, ["commit", "--quiet", "-m", text], when);
  return git(repo, ["rev-parse", "HEAD"]);
}

const exists = (repo: string, sha: string): boolean => {
  try {
    git(repo, ["cat-file", "-e", sha]);
    return true;
  } catch {
    return false;
  }
};

async function place(): Promise<{ root: string; turns: WorkspaceTurns }> {
  const root = await mkdtemp(testTmp("shore-turn-commits-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  return { root, turns: { workspace, repo: join(root, "turns.git") } };
}

function newRepo(root: string, ...path: string[]): string {
  const dir = join(root, ...path);
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "--quiet"]);
  return dir;
}

const standing = (commits: readonly TurnCommit[]): string[] => [...new Set(commits.map(({ repo }) => repo))].map((repo) => git(repo, ["for-each-ref"]) + git(repo, ["status", "--short"]) + git(repo, ["cat-file", "--batch-all-objects", "--batch-check"]));

async function undoCommits(turns: WorkspaceTurns, commits: readonly TurnCommit[]): Promise<CommitsUndone> {
  const before = standing(commits);
  const foreseen = await undoNow(turns, commits, { putBack: new Set() });
  expect(standing(commits), "looking first changes nothing").toEqual(before);
  const done = await undoNow(turns, commits);
  expect(foreseen, "what is said beforehand is what happens").toEqual(done);
  return done;
}

const byRef = (commits: readonly TurnCommit[]): TurnCommit[] => commits.toSorted((a, b) => `${a.repo} ${a.ref}`.localeCompare(`${b.repo} ${b.ref}`));

test("the commits a turn makes are found per branch, from where it stood when the turn began to where it ends, in every repository under the workspace, and a branch that came back to where it was is left out", async () => {
  const { turns } = await place();
  const notes = newRepo(turns.workspace, "notes");
  const deep = newRepo(turns.workspace, "a", "b", "c", "d");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  git(notes, ["branch", "side"], YESTERDAY);
  git(notes, ["branch", "loop"], YESTERDAY);
  const deepStart = commit(deep, "x.md", "deep", YESTERDAY);
  const since = Date.now();
  commit(notes, "a.md", "one");
  const two = commit(notes, "a.md", "two");
  git(notes, ["checkout", "--quiet", "side"]);
  const sideways = commit(notes, "b.md", "side");
  git(notes, ["checkout", "--quiet", "main"]);
  git(notes, ["branch", "fresh"]);
  git(notes, ["branch", "-f", "loop", two]);
  git(notes, ["branch", "-f", "loop", start]);
  const deepNext = commit(deep, "x.md", "deeper");
  expect(byRef(await commitsSince(turns, since))).toEqual(byRef([
    { repo: notes, ref: "refs/heads/main", from: start, to: two },
    { repo: notes, ref: "refs/heads/side", from: start, to: sideways },
    { repo: notes, ref: "refs/heads/fresh", from: ABSENT, to: two },
    { repo: deep, ref: "refs/heads/main", from: deepStart, to: deepNext },
  ]));
  expect(await commitsSince(turns, Date.now() + 5_000)).toEqual([]);
});

test("the reflogs are read from the workspace and the character's home, from the second the turn began, and a failed read says so", async () => {
  const { turns } = await place();
  const asked: string[][] = [];
  const answer = { code: 0, stdout: "/w/r\trefs/heads/main\taaa\tbbb\n/w/r\tHEAD\taaa\tccc\n\n", stderr: "" };
  const character = (home: string | undefined, output = answer) => ({
    user: async () => home === undefined ? undefined : { home },
    run: async (_program: string, args: readonly string[]) => { asked.push([...args]); return output; },
  }) as unknown as CharacterWorkspace;
  expect(await commitsSince({ ...turns, character: character("/home/ada") }, 1_765_000_123_999)).toEqual([{ repo: "/w/r", ref: "refs/heads/main", from: "aaa", to: "bbb" }]);
  await commitsSince({ ...turns, character: character(undefined) }, 1_765_000_123_000);
  expect(asked.map((args) => args.slice(3))).toEqual([["1765000123", turns.workspace, "/home/ada"], ["1765000123", turns.workspace]]);
  expect(asked[0]?.slice(0, 1)).toEqual(["-c"]);
  const failing = { ...turns, character: character(undefined, { code: 1, stdout: "", stderr: " no reflogs \n" }) };
  expect(String(await commitsSince(failing, 0).catch((error: unknown) => error))).toBe("Error: reading git reflogs failed: no reflogs");
  const data = await mkdtemp(testTmp("shore-turn-commits-data-"));
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  await noteTurnCommits(failing, data, { character: "ada", thread: "main", turn: "at_1" }, 0);
  const warnings = warned.mock.calls.length;
  warned.mockRestore();
  expect([footprintsOf(data, { character: "ada", thread: "main", turns: ["at_1"] }), warnings]).toEqual([[], 1]);
});

test("a turn's commits are noted under it", async () => {
  const { turns } = await place();
  const data = await mkdtemp(testTmp("shore-turn-commits-data-"));
  const notes = newRepo(turns.workspace, "notes");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  const since = Date.now();
  const next = commit(notes, "a.md", "next");
  await noteTurnCommits(turns, data, { character: "ada", thread: "main", turn: "at_1" }, since);
  expect(footprintsOf(data, { character: "ada", thread: "main", turns: ["at_1"] }).map((each) => [each.kind, parseCommit(each.value)])).toEqual([["commit", { repo: notes, ref: "refs/heads/main", from: start, to: next }]]);
});

test("a noted commit reads back only whole", () => {
  const whole = { repo: "/r", ref: "refs/heads/main", from: "a", to: "b" };
  expect(parseCommit(JSON.stringify({ ...whole, extra: 1 }))).toEqual(whole);
  for (const broken of [{ ...whole, repo: 1 }, { ...whole, ref: undefined }, { ...whole, from: null }, { ...whole, to: 2 }]) expect(parseCommit(JSON.stringify(broken))).toBeUndefined();
  expect(parseCommit("{")).toBeUndefined();
});

test("undoing a turn's commits puts each branch back, newest first, deletes the branches it made, wipes the commits, and leaves what was pushed or has moved on since", async () => {
  const { root, turns } = await place();
  const notes = newRepo(turns.workspace, "notes");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  git(notes, ["branch", "side"], YESTERDAY);
  const one = commit(notes, "a.md", "one");
  const two = commit(notes, "a.md", "two");
  git(notes, ["checkout", "--quiet", "side"]);
  const sideways = commit(notes, "b.md", "side");
  git(notes, ["checkout", "--quiet", "main"]);
  git(notes, ["branch", "fresh"]);
  git(notes, ["checkout", "--quiet", "-b", "later", start]);
  const since = commit(notes, "c.md", "since");
  git(notes, ["checkout", "--quiet", "main"]);

  const remote = join(root, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  const site = newRepo(turns.workspace, "site");
  const siteStart = commit(site, "s.md", "start", YESTERDAY);
  git(site, ["remote", "add", "origin", remote]);
  git(site, ["push", "--quiet", "origin", "main"], YESTERDAY);
  const published = commit(site, "s.md", "published");
  git(site, ["push", "--quiet", "origin", "main"]);
  git(site, ["checkout", "--quiet", "-b", "draft"]);
  const drafted = commit(site, "s.md", "draft");

  const moved = { repo: notes, ref: "refs/heads/later", from: start, to: one };
  const done = await undoCommits(turns, [
    { repo: notes, ref: "refs/heads/main", from: start, to: one },
    { repo: notes, ref: "refs/heads/main", from: one, to: two },
    { repo: notes, ref: "refs/heads/side", from: start, to: sideways },
    { repo: notes, ref: "refs/heads/fresh", from: ABSENT, to: two },
    moved,
    { repo: site, ref: "refs/heads/main", from: siteStart, to: published },
    { repo: site, ref: "refs/remotes/origin/main", from: siteStart, to: published },
    { repo: site, ref: "refs/heads/draft", from: ABSENT, to: drafted },
  ]);
  expect(done).toEqual({
    undone: [{ repo: site, ref: "refs/heads/main", from: siteStart, to: published }, { repo: notes, ref: "refs/heads/fresh", from: ABSENT, to: two }, { repo: notes, ref: "refs/heads/side", from: start, to: sideways }, { repo: notes, ref: "refs/heads/main", from: one, to: two }, { repo: notes, ref: "refs/heads/main", from: start, to: one }],
    pushed: [{ repo: site, ref: "refs/remotes/origin/main", from: siteStart, to: published }],
    moved: [{ repo: site, ref: "refs/heads/draft", from: ABSENT, to: drafted }, moved],
  });
  expect([git(notes, ["rev-parse", "main"]), git(notes, ["rev-parse", "side"]), git(notes, ["branch", "--list", "fresh"]), git(notes, ["symbolic-ref", "HEAD"]), readFileSync(join(notes, "a.md"), "utf8")]).toEqual([start, start, "", "refs/heads/main", "start"]);
  expect([one, two, sideways, since].map((sha) => exists(notes, sha))).toEqual([false, false, false, true]);
  expect([git(site, ["rev-parse", "main"]), git(site, ["rev-parse", "origin/main"]), git(site, ["symbolic-ref", "HEAD"]), exists(site, published), exists(site, drafted)]).toEqual([siteStart, published, "refs/heads/draft", true, true]);
});

test("a branch that is back where it was before the turn, or before an earlier one that is undone with it, has its commits wiped, and one that stands anywhere else has moved", async () => {
  const { turns } = await place();
  const notes = newRepo(turns.workspace, "notes");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  const one = commit(notes, "a.md", "one");
  const two = commit(notes, "a.md", "two");
  git(notes, ["branch", "side", start]);
  const copy = join(turns.workspace, "copy");
  execFileSync("git", ["clone", "--quiet", notes, copy]);
  git(copy, ["reset", "--quiet", "--hard", start]);
  git(notes, ["reset", "--quiet", "--hard", start]);
  const first = { repo: notes, ref: "refs/heads/main", from: start, to: one };
  const second = { repo: notes, ref: "refs/heads/main", from: one, to: two };
  const side = { repo: notes, ref: "refs/heads/side", from: one, to: two };
  const copied = { repo: copy, ref: "refs/heads/main", from: one, to: two };
  expect(await undoCommits(turns, [second])).toEqual({ undone: [], pushed: [], moved: [second] });
  expect([one, two].map((sha) => exists(notes, sha))).toEqual([true, true]);
  expect(await undoCommits(turns, [first, second, side, copied])).toEqual({ undone: [second, first], pushed: [], moved: [copied, side] });
  expect([git(notes, ["rev-parse", "main"]), readFileSync(join(notes, "a.md"), "utf8")]).toEqual([start, "start"]);
  expect([exists(notes, one), exists(notes, two), exists(copy, two)]).toEqual([false, false, true]);
});

test("a commit on the checked-out branch that has moved on since is left where it is", async () => {
  const { turns } = await place();
  const notes = newRepo(turns.workspace, "notes");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  const one = commit(notes, "a.md", "one");
  const after = commit(notes, "a.md", "after");
  const left = { repo: notes, ref: "refs/heads/main", from: start, to: one };
  expect(await undoCommits(turns, [left])).toEqual({ undone: [], pushed: [], moved: [left] });
  expect([git(notes, ["rev-parse", "main"]), readFileSync(join(notes, "a.md"), "utf8"), exists(notes, one)]).toEqual([after, "after", true]);
});

test("a commit whose files were changed again since is left alone on the branch that is checked out, unless they are put back before, and undone on any other", async () => {
  const { turns } = await place();
  const notes = newRepo(turns.workspace, "notes");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  commit(notes, "b.md", "beside", YESTERDAY);
  const one = commit(notes, "a.md", "one");
  const two = commit(notes, "b.md", "two");
  git(notes, ["branch", "side"]);
  const beside = git(notes, ["rev-parse", "main~2"]);
  const commits = [
    { repo: notes, ref: "refs/heads/side", from: one, to: two },
    { repo: notes, ref: "refs/heads/main", from: beside, to: one },
    { repo: notes, ref: "refs/heads/main", from: one, to: two },
  ] as const;
  writeFileSync(join(notes, "a.md"), "changed since");
  expect(await undoNow(turns, commits, { putBack: new Set([commits[1]]) })).toEqual({ undone: [commits[2], commits[1], commits[0]], pushed: [], moved: [] });
  expect(await undoCommits(turns, commits)).toEqual({ undone: [commits[2], commits[0]], pushed: [], moved: [commits[1]] });
  expect([git(notes, ["rev-parse", "main"]), git(notes, ["rev-parse", "side"]), readFileSync(join(notes, "a.md"), "utf8"), start === beside]).toEqual([one, one, "changed since", false]);
});

test("a commit can't be undone when the one before it is gone", async () => {
  const { turns } = await place();
  const notes = newRepo(turns.workspace, "notes");
  const start = commit(notes, "a.md", "start", YESTERDAY);
  git(notes, ["branch", "side"]);
  const lost = [{ repo: notes, ref: "refs/heads/side", from: "1".repeat(40), to: start }, { repo: notes, ref: "refs/heads/main", from: ABSENT, to: start }];
  expect(await undoCommits(turns, lost)).toEqual({ undone: [], pushed: [], moved: [...lost].reverse() });
  expect([git(notes, ["rev-parse", "main"]), git(notes, ["rev-parse", "side"])]).toEqual([start, start]);
});

test.skipIf(Bun.which("git-lfs") === null)("undoing a commit wipes the Git LFS files it added", async () => {
  const { turns } = await place();
  const art = newRepo(turns.workspace, "art");
  git(art, ["lfs", "install", "--local", "--skip-repo"]);
  git(art, ["lfs", "track", "*.bin"]);
  git(art, ["add", ".gitattributes"], YESTERDAY);
  git(art, ["commit", "--quiet", "-m", "attributes"], YESTERDAY);
  const start = git(art, ["rev-parse", "HEAD"]);
  writeFileSync(join(art, "big.bin"), randomBytes(4096));
  git(art, ["add", "big.bin"]);
  git(art, ["commit", "--quiet", "-m", "big"]);
  const big = git(art, ["rev-parse", "HEAD"]);
  const objects = (): number => readdirSync(join(art, ".git", "lfs", "objects"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
  expect(objects()).toBe(1);
  expect((await undoCommits(turns, [{ repo: art, ref: "refs/heads/main", from: start, to: big }])).undone).toHaveLength(1);
  expect([objects(), exists(art, big)]).toEqual([0, false]);
});
