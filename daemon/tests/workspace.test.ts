import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { envWithoutInheritedGitRepo } from "../src/tools/process.ts";
import { ensureWorkspaceGitRepo, gitCommitAll, gitHead, gitPushWorkspace } from "../src/tools/workspace.ts";
import { outcomeOf } from "./support/outcome.ts";
import { restoreTestEnv, setTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";

afterEach(() => {
  restoreTestEnv();
});

function tempDir(): string {
  mkdirSync(testTmp(""), { recursive: true });
  return mkdtempSync(testTmp("workspace-git-"));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@shore.local", ...args], { cwd, env: envWithoutInheritedGitRepo(), encoding: "utf8" }).trim();
}

function standInLfs(codes: { version: number; push: number }): () => string[] {
  const bin = tempDir();
  const log = join(bin, "lfs.log");
  writeFileSync(join(bin, "git-lfs"), [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${log}'`,
    `case "$1" in version) exit ${String(codes.version)} ;; push) echo 'no network' >&2; exit ${String(codes.push)} ;; esac`,
    "",
  ].join("\n"));
  chmodSync(join(bin, "git-lfs"), 0o755);
  setTestEnv("PATH", `${bin}:${process.env["PATH"] ?? ""}`);
  return () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

async function committedWorkspace(): Promise<string> {
  const workspace = join(tempDir(), "workspace");
  await ensureWorkspaceGitRepo(workspace);
  writeFileSync(join(workspace, "MEMORY.md"), "memory\n");
  await gitCommitAll(workspace, "Ada", "start");
  return workspace;
}

async function pushedWorkspace(): Promise<{ workspace: string; remote: string }> {
  const workspace = await committedWorkspace();
  const remote = join(tempDir(), "remote.git");
  git(tempDir(), "init", "--quiet", "--bare", remote);
  git(workspace, "remote", "add", "origin", remote);
  git(workspace, "push", "--quiet", "--set-upstream", "origin", "HEAD");
  return { workspace, remote };
}

describe("a workspace's git repository", () => {
  test("is made once, and is not made at all when asked to stop", async () => {
    const workspace = join(tempDir(), "workspace");
    expect(await ensureWorkspaceGitRepo(workspace)).toBe(true);
    expect(existsSync(join(workspace, ".git", "HEAD"))).toBe(true);
    expect(await ensureWorkspaceGitRepo(workspace)).toBe(false);
    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    expect(await outcomeOf(ensureWorkspaceGitRepo(workspace, controller.signal))).toThrow(reason);
    expect(await outcomeOf(ensureWorkspaceGitRepo(join(tempDir(), "other"), controller.signal))).toThrow(reason);
  });

  test("that git can't make says why", async () => {
    const workspace = tempDir();
    symlinkSync(join(workspace, "nowhere", "repo"), join(workspace, ".git"));
    expect(await outcomeOf(ensureWorkspaceGitRepo(workspace))).toThrow(/^git init failed: fatal: /);
  });

  test("commits nothing, and has no HEAD, where there is no repository of its own, even inside another", async () => {
    const outer = tempDir();
    git(outer, "init", "--quiet");
    git(outer, "commit", "--quiet", "--allow-empty", "-m", "outer");
    git(outer, "remote", "add", "origin", join(tempDir(), "nowhere.git"));
    const workspace = join(outer, "workspace");
    mkdirSync(workspace);
    writeFileSync(join(workspace, "MEMORY.md"), "memory\n");
    expect(await gitCommitAll(workspace, "Ada", "memory")).toBe(false);
    expect(await gitHead(workspace)).toBeUndefined();
    expect(await gitPushWorkspace(workspace)).toBe(false);
    expect(git(outer, "log", "--format=%s")).toBe("outer");
  });

  test("has no HEAD before its first commit, and the commit it is on after", async () => {
    const workspace = join(tempDir(), "workspace");
    await ensureWorkspaceGitRepo(workspace);
    expect(await gitHead(workspace)).toBeUndefined();
    writeFileSync(join(workspace, "MEMORY.md"), "memory\n");
    await gitCommitAll(workspace, "Ada", "start");
    expect(await gitHead(workspace)).toBe(git(workspace, "rev-parse", "HEAD"));
  });

  test("says why it could not stage or commit", async () => {
    const workspace = await committedWorkspace();
    writeFileSync(join(workspace, "MEMORY.md"), "changed\n");
    expect(await outcomeOf(gitCommitAll(workspace, "", "nameless"))).toThrow(/^git commit failed: /);
    writeFileSync(join(workspace, ".git", "index.lock"), "");
    expect(await outcomeOf(gitCommitAll(workspace, "Ada", "locked"))).toThrow(/^git add failed: fatal: Unable to create /);
  });
});

describe("pushing a workspace", () => {
  test("pushes without Git LFS when it isn't installed", async () => {
    const lfs = standInLfs({ version: 1, push: 1 });
    const { workspace, remote } = await pushedWorkspace();
    writeFileSync(join(workspace, "MEMORY.md"), "more\n");
    await gitCommitAll(workspace, "Ada", "more");
    expect(await gitPushWorkspace(workspace)).toBe(true);
    expect(git(remote, "log", "--format=%s", "-1")).toBe("more");
    expect(lfs()).toEqual(["version"]);
  });

  test("uploads the branch's LFS objects to its push remote first, and says why when that fails", async () => {
    const { workspace } = await pushedWorkspace();
    const branch = git(workspace, "symbolic-ref", "HEAD");
    const lfs = standInLfs({ version: 0, push: 0 });
    expect(await gitPushWorkspace(workspace)).toBe(true);
    expect(lfs()).toEqual(["version", `push origin ${branch}`]);
    standInLfs({ version: 0, push: 1 });
    expect(await outcomeOf(gitPushWorkspace(workspace))).toThrow("git lfs push failed: no network");
  });

  test("uploads no LFS objects for a branch with no push remote", async () => {
    const workspace = await committedWorkspace();
    git(workspace, "remote", "add", "backup", join(tempDir(), "backup.git"));
    const lfs = standInLfs({ version: 0, push: 1 });
    expect(await outcomeOf(gitPushWorkspace(workspace))).toThrow(/^git push failed: /);
    expect(lfs()).toEqual(["version"]);
  });

  test("says why the push failed", async () => {
    standInLfs({ version: 1, push: 1 });
    const { workspace, remote } = await pushedWorkspace();
    rmSync(remote, { recursive: true });
    writeFileSync(join(workspace, "MEMORY.md"), "more\n");
    await gitCommitAll(workspace, "Ada", "more");
    expect(await outcomeOf(gitPushWorkspace(workspace))).toThrow(/^git push failed: /);
  });
});
