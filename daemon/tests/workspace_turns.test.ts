import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Message } from "../src/engine/types.ts";
import { shoreLog } from "../src/log.ts";
import { required } from "../src/util/required.ts";
import { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import {
  aliasTurn,
  isolatedTurnsRepo,
  pruneTurns,
  recordedTurns,
  redoTurns,
  replyVersions,
  undoTurns,
  withWriteWindow,
  WorkspaceRecorder,
  workspaceTurnsFor,
  type WorkspaceTurns,
} from "../src/tools/workspace_turns.ts";
import { ensureWorkspaceGitRepo, gitCommitAll, gitHead } from "../src/tools/workspace.ts";
import { CAN_SWITCH_USERS, daemonCapabilities, ownUserAs } from "./support/stand_in_user.ts";
import { until } from "./support/until.ts";

afterEach(() => {
  mock.restore();
});

function setup(): WorkspaceTurns {
  const root = mkdtempSync(join(tmpdir(), "shore-turns-"));
  const turns = workspaceTurnsFor({ config: join(root, "config"), cache: join(root, "cache"), workspace: join(root, "workspace") }, "Ada");
  mkdirSync(turns.workspace, { recursive: true });
  return turns;
}

const file = (turns: WorkspaceTurns, path: string): string => join(turns.workspace, path);
const read = (turns: WorkspaceTurns, path: string): string => readFileSync(file(turns, path), "utf8");
const write = (turns: WorkspaceTurns, path: string, text: string): void => {
  mkdirSync(join(file(turns, path), ".."), { recursive: true });
  writeFileSync(file(turns, path), text);
};

const gitIn = (turns: WorkspaceTurns, ...args: string[]): string =>
  execFileSync("git", args, { cwd: turns.workspace, encoding: "utf8" }).trim();

const commit = (turns: WorkspaceTurns, message: string): void => {
  gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-m", message);
};

async function startedRepo(): Promise<{ turns: WorkspaceTurns; start: string | undefined }> {
  const turns = setup();
  await ensureWorkspaceGitRepo(turns.workspace);
  write(turns, "SOUL.md", "soul\n");
  await gitCommitAll(turns.workspace, "Ada", "start");
  return { turns, start: await gitHead(turns.workspace) };
}

async function turn(turns: WorkspaceTurns, version: string, change: () => void, thread = "main"): Promise<void> {
  const recorder = new WorkspaceRecorder(turns);
  await recorder.track(async () => change());
  await recorder.settle(thread, version);
}

async function warningsFrom(during: () => Promise<unknown>): Promise<string[]> {
  const warn = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    await during();
    return warn.mock.calls.map(([line]) => String(line));
  } finally {
    warn.mockRestore();
  }
}

function leftHeadAlone(turns: WorkspaceTurns, reason: string): string {
  return `shore: left HEAD alone in ${turns.workspace} while undoing a reply's workspace changes: ${reason}`;
}

function said(version: string): Message {
  return { msg_id: `m_${version}`, role: "user", content: "hi", images: [], content_blocks: [{ type: "text", text: "hi" }], timestamp: "2026-10-08T00:00:00Z", version };
}

function reply(version: string, alternatives: string[] = []): Message {
  return {
    msg_id: `m_${version}`,
    role: "assistant",
    content: "hi",
    images: [],
    content_blocks: [{ type: "text", text: "hi" }],
    timestamp: "2026-10-08T00:00:00Z",
    version,
    ...(alternatives.length === 0 ? {} : { alternatives: alternatives.map((alt) => ({ content: "", images: [], content_blocks: [], timestamp: "", version: alt })) }),
  };
}

describe("workspace turns", () => {
  test("undo puts back created, modified, and deleted files, and redo replays them", async () => {
    const turns = setup();
    write(turns, "MEMORY.md", "old memory\n");
    write(turns, "gone.txt", "bye\n");
    await turn(turns, "mv_1", () => {
      write(turns, "MEMORY.md", "new memory\n");
      write(turns, "notes/deep/today.md", "fresh\n");
      rmSync(file(turns, "gone.txt"));
    });

    const undone = await undoTurns(turns, "main", ["mv_1"]);
    expect(undone.skipped).toEqual([]);
    expect(undone.restored.sort()).toEqual(["MEMORY.md", "gone.txt", "notes/deep/today.md"]);
    expect(read(turns, "MEMORY.md")).toBe("old memory\n");
    expect(read(turns, "gone.txt")).toBe("bye\n");
    expect(existsSync(file(turns, "notes"))).toBe(false);

    await redoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "MEMORY.md")).toBe("new memory\n");
    expect(read(turns, "notes/deep/today.md")).toBe("fresh\n");
    expect(existsSync(file(turns, "gone.txt"))).toBe(false);
  });

  test("undo restores modes and symlinks", async () => {
    const turns = setup();
    write(turns, "run.sh", "echo hi\n");
    chmodSync(file(turns, "run.sh"), 0o755);
    symlinkSync("run.sh", file(turns, "link"));
    await turn(turns, "mv_1", () => {
      chmodSync(file(turns, "run.sh"), 0o644);
      rmSync(file(turns, "link"));
      write(turns, "link", "plain\n");
    });

    await undoTurns(turns, "main", ["mv_1"]);
    expect(lstatSync(file(turns, "run.sh")).mode & 0o111).not.toBe(0);
    expect(lstatSync(file(turns, "link")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(file(turns, "link"))).toBe("run.sh");
  });

  test("files changed after the turn are skipped, not overwritten", async () => {
    const turns = setup();
    write(turns, "a.md", "a0\n");
    write(turns, "b.md", "b0\n");
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a1\n");
      write(turns, "b.md", "b1\n");
    });
    write(turns, "b.md", "b2 by the user\n");

    const undone = await undoTurns(turns, "main", ["mv_1"]);
    expect(undone).toEqual({ restored: ["a.md"], skipped: ["b.md"] });
    expect(read(turns, "a.md")).toBe("a0\n");
    expect(read(turns, "b.md")).toBe("b2 by the user\n");
  });

  test("undoing several turns newest first walks back to before the oldest", async () => {
    const turns = setup();
    write(turns, "log.md", "0\n");
    await turn(turns, "mv_1", () => write(turns, "log.md", "1\n"));
    await turn(turns, "mv_2", () => write(turns, "log.md", "2\n"));

    await undoTurns(turns, "main", ["mv_2", "mv_1"]);
    expect(read(turns, "log.md")).toBe("0\n");
  });

  test("turns without changes or without records are no-ops", async () => {
    const turns = setup();
    write(turns, "same.md", "x\n");
    await turn(turns, "mv_1", () => undefined);
    expect(await recordedTurns(turns, "main", ["mv_1", "mv_missing"])).toEqual([]);
    expect(await undoTurns(turns, "main", ["mv_1", "mv_missing"])).toEqual({ restored: [], skipped: [] });
    expect(read(turns, "same.md")).toBe("x\n");
  });

  test("threads keep separate records", async () => {
    const turns = setup();
    await turn(turns, "mv_1", () => write(turns, "side.md", "side\n"), "side thread");
    expect(await recordedTurns(turns, "main", ["mv_1"])).toEqual([]);
    expect(await recordedTurns(turns, "side thread", ["mv_1"])).toEqual(["mv_1"]);
  });

  test("an alias survives a reply edit", async () => {
    const turns = setup();
    await turn(turns, "mv_1", () => write(turns, "x.md", "x\n"));
    await aliasTurn(turns, "main", "mv_1", "mv_edited");
    await undoTurns(turns, "main", ["mv_edited"]);
    expect(existsSync(file(turns, "x.md"))).toBe(false);
  });

  test("prune drops records for replies no longer in the conversation", async () => {
    const turns = setup();
    await turn(turns, "mv_1", () => write(turns, "1.md", "1\n"));
    await turn(turns, "mv_2", () => write(turns, "2.md", "2\n"));
    await turn(turns, "mv_3", () => write(turns, "3.md", "3\n"));

    await pruneTurns(turns, "main", [reply("mv_3", ["mv_1"])]);
    expect(await recordedTurns(turns, "main", ["mv_1", "mv_2", "mv_3"])).toEqual(["mv_1", "mv_3"]);
  });

  test("prune can wipe what a dropped reply's records held at once, and otherwise leaves it to git's own time", async () => {
    const stored = (turns: WorkspaceTurns, text: string): boolean => {
      const sha = execFileSync("git", ["hash-object", "--stdin"], { input: text, encoding: "utf8" }).trim();
      try {
        execFileSync("git", ["-C", turns.repo, "cat-file", "-e", sha], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    };
    const lazy = setup();
    await turn(lazy, "mv_1", () => write(lazy, "1.md", "lazy secret\n"));
    await pruneTurns(lazy, "main", []);
    expect([await recordedTurns(lazy, "main", ["mv_1"]), stored(lazy, "lazy secret\n")]).toEqual([[], true]);
    const eager = setup();
    await turn(eager, "mv_1", () => write(eager, "1.md", "eager secret\n"));
    rmSync(file(eager, "1.md"));
    await turn(eager, "mv_2", () => write(eager, "2.md", "kept\n"));
    await pruneTurns(eager, "main", [reply("mv_2")], { now: true });
    expect([await recordedTurns(eager, "main", ["mv_1", "mv_2"]), stored(eager, "eager secret\n"), stored(eager, "kept\n")]).toEqual([["mv_2"], false, true]);
  });

  test("a recorder knows whether the turn ran anything in the workspace", async () => {
    const recorder = new WorkspaceRecorder(setup());
    expect(recorder.used).toBe(false);
    await recorder.track(async () => {});
    expect(recorder.used).toBe(true);
  });

  test("the character's own git repo is left alone", async () => {
    const turns = setup();
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    const head = await gitHead(turns.workspace);

    await turn(turns, "mv_1", () => write(turns, "SOUL.md", "changed\n"));
    await undoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "SOUL.md")).toBe("soul\n");
    expect(await gitHead(turns.workspace)).toBe(head);
    expect(await gitCommitAll(turns.workspace, "Ada", "noop")).toBe(false);
    expect(existsSync(join(turns.workspace, ".git", "refs", "turns"))).toBe(false);
  });

  test("undoing a turn that committed moves HEAD back, and redo moves it forward", async () => {
    const turns = setup();
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    const start = await gitHead(turns.workspace);

    await turn(turns, "mv_1", () => {
      write(turns, "notes/today.md", "note\n");
      gitIn(turns, "add", "-A");
      gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-m", "today's note");
    });
    const committed = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(existsSync(file(turns, "notes"))).toBe(false);
    expect(await gitHead(turns.workspace)).toBe(start);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");

    await redoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "notes/today.md")).toBe("note\n");
    expect(await gitHead(turns.workspace)).toBe(committed);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");
  });

  test("undoing a pushed commit reverts it instead of rewriting history", async () => {
    const turns = setup();
    const remote = `${turns.workspace}-remote.git`;
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    gitIn(turns, "remote", "add", "origin", remote);
    gitIn(turns, "push", "--quiet", "--set-upstream", "origin", "HEAD");

    await turn(turns, "mv_1", () => {
      write(turns, "SOUL.md", "changed\n");
      gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-am", "new soul");
      gitIn(turns, "push", "--quiet");
    });
    const pushed = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "SOUL.md")).toBe("soul\n");
    expect(gitIn(turns, "log", "-1", "--format=%P %s")).toBe(`${pushed} Revert "new soul"`);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");

    await redoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "SOUL.md")).toBe("changed\n");
    expect(await gitHead(turns.workspace)).toBe(pushed);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");
  });

  test("undoing a pushed commit that is to be dropped takes it off the branch, but reverts one that has been amended since", async () => {
    const turns = setup();
    const remote = `${turns.workspace}-remote.git`;
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    gitIn(turns, "remote", "add", "origin", remote);
    gitIn(turns, "push", "--quiet", "--set-upstream", "origin", "HEAD");
    const start = gitIn(turns, "rev-parse", "HEAD");
    const change = (): void => {
      write(turns, "SOUL.md", "changed\n");
      gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-am", "new soul");
      gitIn(turns, "push", "--quiet", "--force");
    };

    await turn(turns, "mv_1", change);
    expect(await undoTurns(turns, "main", ["mv_1"], { dropPushed: true })).toEqual({ restored: ["SOUL.md"], skipped: [] });
    expect([read(turns, "SOUL.md"), gitIn(turns, "rev-parse", "HEAD"), gitIn(turns, "status", "--porcelain")]).toEqual(["soul\n", start, ""]);

    await turn(turns, "mv_2", change);
    gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "--amend", "-m", "newer soul");
    gitIn(turns, "push", "--quiet", "--force");
    const amended = gitIn(turns, "rev-parse", "HEAD");
    await undoTurns(turns, "main", ["mv_2"], { dropPushed: true });
    expect([read(turns, "SOUL.md"), gitIn(turns, "log", "-1", "--format=%P")]).toEqual(["soul\n", amended]);
  });

  test("undoing a reply that pushed a commit in each of two tool calls reverts them together, and redo returns to the pushed head", async () => {
    const turns = setup();
    const remote = `${turns.workspace}-remote.git`;
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    gitIn(turns, "remote", "add", "origin", remote);
    gitIn(turns, "push", "--quiet", "--set-upstream", "origin", "HEAD");
    const recorder = new WorkspaceRecorder(turns);
    for (const name of ["a", "b"]) {
      await recorder.track(async () => {
        write(turns, `${name}.md`, `${name}\n`);
        gitIn(turns, "add", "-A");
        commit(turns, name);
        gitIn(turns, "push", "--quiet");
      });
    }
    await recorder.settle("main", "mv_1");
    const pushed = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(gitIn(turns, "log", "-1", "--format=%P %s")).toBe(`${pushed} Revert 2 commits`);
    expect(existsSync(file(turns, "a.md")) || existsSync(file(turns, "b.md"))).toBe(false);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");

    await redoTurns(turns, "main", ["mv_1"]);
    expect(await gitHead(turns.workspace)).toBe(pushed);
  });

  test("a record whose later tool call lost its closing snapshot still undoes the calls that kept both", async () => {
    const turns = setup();
    write(turns, "kept.md", "before\n");
    await turn(turns, "mv_1", () => { write(turns, "kept.md", "after\n"); });
    const base = `refs/turns/${Buffer.from("main", "utf8").toString("hex")}/mv_1`;
    const refs = execFileSync("git", ["--git-dir", turns.repo, "for-each-ref", "--format=%(refname) %(objectname)", base], { encoding: "utf8" }).trim().split("\n");
    const before = required(refs.find((line) => line.split(" ")[0]?.endsWith("/before"))).split(" ")[1];
    execFileSync("git", ["--git-dir", turns.repo, "update-ref", `${base}/9/before`, required(before)]);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "kept.md")).toBe("before\n");
  });

  test("a tool call whose snapshot before or after couldn't be taken is recorded as nothing, without failing the reply", async () => {
    for (const failing of [1, 2]) {
      const turns = setup();
      write(turns, "note.md", "before\n");
      const realRun = CharacterWorkspace.prototype.run.bind(new CharacterWorkspace(turns.workspace));
      let trees = 0;
      const run = spyOn(CharacterWorkspace.prototype, "run").mockImplementation(async (command, args, options) => {
        if (command === "git" && args.includes("write-tree") && ++trees === failing) return { code: 1, stdout: "", stderr: "disk full" };
        return await realRun(command, args, options);
      });
      try {
        const recorder = new WorkspaceRecorder(turns);
        await recorder.track(async () => { write(turns, "note.md", "after\n"); });
        await recorder.settle("main", "mv_1");
      } finally {
        run.mockRestore();
      }
      expect(await recordedTurns(turns, "main", ["mv_1"]), `snapshot ${String(failing)} failed`).toEqual([]);
    }
  });

  test("a reply whose first commit was reworded by a tool call that went unrecorded is undone past both commits, and redone to its last", async () => {
    const { turns, start } = await startedRepo();
    const realRun = CharacterWorkspace.prototype.run.bind(new CharacterWorkspace(turns.workspace));
    let trees = 0;
    const run = spyOn(CharacterWorkspace.prototype, "run").mockImplementation(async (command, args, options) => {
      if (command === "git" && args.includes("write-tree") && options?.env?.["GIT_INDEX_FILE"] === undefined && ++trees === 3) return { code: 1, stdout: "", stderr: "disk full" };
      return await realRun(command, args, options);
    });
    try {
      const recorder = new WorkspaceRecorder(turns);
      await recorder.track(async () => {
        write(turns, "a.md", "a\n");
        gitIn(turns, "add", "-A");
        commit(turns, "a");
      });
      await recorder.track(async () => {
        gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "--amend", "-m", "a, reworded");
      });
      await recorder.track(async () => {
        write(turns, "b.md", "b\n");
        gitIn(turns, "add", "-A");
        commit(turns, "b");
      });
      await recorder.settle("main", "mv_1");
    } finally {
      run.mockRestore();
    }
    expect(trees).toBe(5);
    const last = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(await gitHead(turns.workspace)).toBe(start);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");

    await redoTurns(turns, "main", ["mv_1"]);
    expect(await gitHead(turns.workspace)).toBe(last);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");
  });

  test("commits made after the turn keep HEAD where it is", async () => {
    const turns = setup();
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-m", "a");
    });
    write(turns, "b.md", "b\n");
    await gitCommitAll(turns.workspace, "Ada", "later");
    const later = await gitHead(turns.workspace);

    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "HEAD has moved since")]);
    expect(await gitHead(turns.workspace)).toBe(later);
  });

  test("a commit made since that changes no file keeps HEAD where it is too, and so does one made after an undo", async () => {
    const { turns, start } = await startedRepo();
    const empty = (): string => gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "--allow-empty", "-m", "a note");
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    const made = gitIn(turns, "rev-parse", "HEAD");
    empty();
    const later = await gitHead(turns.workspace);
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "HEAD has moved since")]);
    expect([await gitHead(turns.workspace), existsSync(file(turns, "a.md"))]).toEqual([later, false]);

    gitIn(turns, "reset", "--quiet", "--hard", made);
    await undoTurns(turns, "main", ["mv_1"]);
    expect(await gitHead(turns.workspace)).toBe(start);
    empty();
    const after = await gitHead(turns.workspace);
    await redoTurns(turns, "main", ["mv_1"]);
    expect([await gitHead(turns.workspace), read(turns, "a.md")]).toEqual([after, "a\n"]);
  });

  test("two replies whose commits were pushed are undone and redone one after the other, back to the last pushed commit", async () => {
    const { turns } = await startedRepo();
    const remote = `${turns.workspace}-remote.git`;
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    gitIn(turns, "remote", "add", "origin", remote);
    for (const [version, name] of [["mv_1", "a"], ["mv_2", "b"]] as const) {
      await turn(turns, version, () => {
        write(turns, `${name}.md`, `${name}\n`);
        gitIn(turns, "add", "-A");
        commit(turns, name);
        gitIn(turns, "push", "--quiet", "--set-upstream", "origin", "HEAD");
      });
    }
    const last = (): string => gitIn(turns, "log", "-1", "--format=%s");
    const there = (): boolean[] => ["a.md", "b.md"].map((name) => existsSync(file(turns, name)));
    const steps: [string, boolean[]][] = [];
    for (const step of [() => undoTurns(turns, "main", ["mv_2"]), () => undoTurns(turns, "main", ["mv_1"]), () => redoTurns(turns, "main", ["mv_1"]), () => redoTurns(turns, "main", ["mv_2"])]) {
      await step();
      steps.push([last(), there()]);
      expect(gitIn(turns, "status", "--porcelain")).toBe("");
    }
    expect(steps).toEqual([['Revert "b"', [true, false]], ['Revert "a"', [false, false]], ['Reapply "a"', [true, false]], ["b", [true, true]]]);
  });

  test("a missing workspace records nothing", async () => {
    const turns = setup();
    rmSync(turns.workspace, { recursive: true });
    await turn(turns, "mv_1", () => undefined);
    expect(await recordedTurns(turns, "main", ["mv_1"])).toEqual([]);
    expect(await undoTurns(turns, "main", ["mv_1"])).toEqual({ restored: [], skipped: [] });
  });

  test("a tool call that makes the workspace is undone back to an empty one, and redone", async () => {
    const turns = setup();
    rmSync(turns.workspace, { recursive: true });
    await turn(turns, "mv_1", () => write(turns, "notes/reply-1.md", "hi\n"));
    expect(await recordedTurns(turns, "main", ["mv_1"])).toEqual(["mv_1"]);

    expect(await undoTurns(turns, "main", ["mv_1"])).toEqual({ restored: ["notes/reply-1.md"], skipped: [] });
    expect(existsSync(file(turns, "notes"))).toBe(false);

    await redoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "notes/reply-1.md")).toBe("hi\n");
  });

  test("a history that can't note the empty workspace, or can't be read, has nothing to undo and says why", async () => {
    const turns = setup();
    rmSync(turns.workspace, { recursive: true });
    const realRun = CharacterWorkspace.prototype.run.bind(new CharacterWorkspace(turns.workspace));
    let failing = "mktree";
    const run = spyOn(CharacterWorkspace.prototype, "run").mockImplementation(async (command, args, options) => {
      if (command === "git" && args.includes(failing)) return { code: 1, stdout: "", stderr: "disk full" };
      return await realRun(command, args, options);
    });
    const warn = spyOn(shoreLog, "warn");
    try {
      await turn(turns, "mv_1", () => write(turns, "notes/reply-1.md", "hi\n"));
      expect(warn.mock.calls.map(([line]) => String(line))).toEqual([`shore: workspace turn history unavailable for ${turns.workspace}: git mktree failed: disk full`]);
      expect(await recordedTurns(turns, "main", ["mv_1"])).toEqual([]);

      failing = "none";
      await turn(turns, "mv_2", () => write(turns, "notes/reply-2.md", "hi\n"));
      failing = "for-each-ref";
      warn.mockClear();
      expect(await recordedTurns(turns, "main", ["mv_2"])).toEqual([]);
      expect(warn.mock.calls.map(([line]) => String(line))).toEqual([`shore: workspace turn history unavailable for ${turns.workspace}: git for-each-ref failed: disk full`]);
      expect(await undoTurns(turns, "main", ["mv_2"])).toEqual({ restored: [], skipped: [] });
      expect(read(turns, "notes/reply-2.md")).toBe("hi\n");
    } finally {
      run.mockRestore();
      warn.mockRestore();
    }
  });

  test("undoing a reply leaves files another reply changed while its tool call ran", async () => {
    const turns = setup();
    write(turns, "a.md", "a0\n");
    write(turns, "b.md", "b0\n");
    const first = new WorkspaceRecorder(turns);
    const second = new WorkspaceRecorder(turns);
    await first.track(async () => {
      write(turns, "a.md", "a1\n");
      await second.track(async () => write(turns, "b.md", "b1 from the other thread\n"));
    });
    await first.settle("main", "mv_1");
    await second.settle("side", "mv_2");

    const undone = await undoTurns(turns, "main", ["mv_1"]);
    expect(undone).toEqual({ restored: ["a.md"], skipped: ["b.md"] });
    expect(read(turns, "a.md")).toBe("a0\n");
    expect(read(turns, "b.md")).toBe("b1 from the other thread\n");
  });

  test("undoing a reply keeps a compaction commit made while its tool call ran", async () => {
    const turns = setup();
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => {
      write(turns, "a.md", "a\n");
      await withWriteWindow(turns, {}, async () => {
        write(turns, "memory/fact.md", "remembered\n");
        gitIn(turns, "add", "memory");
        gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-m", "memory");
        return { value: undefined, paths: ["memory/fact.md"], head: true };
      });
    });
    await recorder.settle("main", "mv_1");
    const compacted = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
    expect(read(turns, "memory/fact.md")).toBe("remembered\n");
    expect(await gitHead(turns.workspace)).toBe(compacted);
  });

  test("undoing a reply keeps a commit another writer made while its tool call ran, even one that changed no file", async () => {
    const { turns } = await startedRepo();
    write(turns, "memory/fact.md", "remembered\n");
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => {
      write(turns, "a.md", "a\n");
      await withWriteWindow(turns, {}, async () => {
        gitIn(turns, "add", "memory");
        commit(turns, "memory");
        return { value: undefined, paths: [], head: true };
      });
    });
    await recorder.settle("main", "mv_1");
    const committed = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
    expect(read(turns, "memory/fact.md")).toBe("remembered\n");
    expect(await gitHead(turns.workspace)).toBe(committed);
  });

  test("undoing a reply leaves a file written by another reply whose tool call outlasted its own", async () => {
    const turns = setup();
    write(turns, "a.md", "a0\n");
    write(turns, "b.md", "b0\n");
    const first = new WorkspaceRecorder(turns);
    const second = new WorkspaceRecorder(turns);
    const wrote = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let other: Promise<void> = Promise.resolve();
    await first.track(async () => {
      other = second.track(async () => {
        write(turns, "b.md", "b1 from the other thread\n");
        wrote.resolve();
        await finish.promise;
      });
      await wrote.promise;
      write(turns, "a.md", "a1\n");
    });
    finish.resolve();
    await other;
    await first.settle("main", "mv_1");
    await second.settle("side", "mv_2");

    expect((await undoTurns(turns, "main", ["mv_1"])).skipped).toContain("b.md");
    expect(read(turns, "b.md")).toBe("b1 from the other thread\n");
  });

  test("undoing a reply keeps a commit another reply made while its tool call ran", async () => {
    const { turns } = await startedRepo();
    const first = new WorkspaceRecorder(turns);
    const second = new WorkspaceRecorder(turns);
    await first.track(async () => {
      write(turns, "a.md", "a\n");
      await second.track(async () => {
        write(turns, "b.md", "b\n");
        gitIn(turns, "add", "b.md");
        commit(turns, "b");
      });
    });
    await first.settle("main", "mv_1");
    await second.settle("side", "mv_2");
    const committed = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
    expect(read(turns, "b.md")).toBe("b\n");
    expect(await gitHead(turns.workspace)).toBe(committed);
  });

  test("an alias of a reply with several tool calls undoes all of them", async () => {
    const turns = setup();
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => write(turns, "x.md", "x\n"));
    await recorder.track(async () => write(turns, "y.md", "y\n"));
    await recorder.settle("main", "mv_1");
    await aliasTurn(turns, "main", "mv_1", "mv_edited");

    await undoTurns(turns, "main", ["mv_edited"]);
    expect(existsSync(file(turns, "x.md"))).toBe(false);
    expect(existsSync(file(turns, "y.md"))).toBe(false);
  });

  test("undoing a reply whose dozen tool calls each rewrote one file puts back the original, and redo the last", async () => {
    const turns = setup();
    write(turns, "log.md", "0\n");
    const recorder = new WorkspaceRecorder(turns);
    for (let call = 1; call <= 12; call += 1) {
      await recorder.track(async () => write(turns, "log.md", `${String(call)}\n`));
    }
    await recorder.settle("main", "mv_1");

    await undoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "log.md")).toBe("0\n");
    await redoTurns(turns, "main", ["mv_1"]);
    expect(read(turns, "log.md")).toBe("12\n");
  });

  test("undoing a reply puts back the original when its next tool call starts the moment the last one returns", async () => {
    const turns = setup();
    write(turns, "log.md", "0\n");
    const recorder = new WorkspaceRecorder(turns);
    const secondStarted = Promise.withResolvers<void>();
    let hold: Promise<unknown> | undefined;
    const call = CharacterWorkspace.prototype.call.bind(new CharacterWorkspace(turns.workspace));
    const spy = spyOn(CharacterWorkspace.prototype, "call").mockImplementation((op, args, signal) => {
      const held = hold;
      hold = undefined;
      return Promise.resolve(held).then(() => call(op, args, signal));
    });
    try {
      await recorder.track(async () => {
        write(turns, "log.md", "1\n");
        hold = Promise.race([secondStarted.promise, Bun.sleep(100)]);
      });
      await recorder.track(async () => {
        secondStarted.resolve();
        write(turns, "log.md", "2\n");
      });
      await recorder.settle("main", "mv_1");

      await undoTurns(turns, "main", ["mv_1"]);
      expect(read(turns, "log.md")).toBe("0\n");
    } finally {
      spy.mockRestore();
    }
  });

  test("undoing a reply that committed in two tool calls moves HEAD back past both, and redo forward past both", async () => {
    const { turns, start } = await startedRepo();
    const recorder = new WorkspaceRecorder(turns);
    for (const name of ["a", "b"]) {
      await recorder.track(async () => {
        write(turns, `${name}.md`, `${name}\n`);
        gitIn(turns, "add", "-A");
        commit(turns, name);
      });
    }
    await recorder.settle("main", "mv_1");
    const end = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(await gitHead(turns.workspace)).toBe(start);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");

    await redoTurns(turns, "main", ["mv_1"]);
    expect(await gitHead(turns.workspace)).toBe(end);
    expect(gitIn(turns, "status", "--porcelain")).toBe("");
  });

  test("undoing a reply whose tool call ran while an undo moved HEAD does not bring the undone commit back", async () => {
    const { turns, start } = await startedRepo();
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => {
      write(turns, "c.md", "c\n");
      await undoTurns(turns, "main", ["mv_1"]);
    });
    await recorder.settle("side", "mv_2");
    expect(await gitHead(turns.workspace)).toBe(start);

    await undoTurns(turns, "side", ["mv_2"]);
    expect(existsSync(file(turns, "c.md"))).toBe(false);
    expect(await gitHead(turns.workspace)).toBe(start);
  });

  test("undoing a reply that committed while an undo of file changes ran still moves HEAD back", async () => {
    const { turns, start } = await startedRepo();
    await turn(turns, "mv_1", () => write(turns, "x.md", "x\n"));
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => {
      await undoTurns(turns, "main", ["mv_1"]);
      write(turns, "b.md", "b\n");
      gitIn(turns, "add", "b.md");
      commit(turns, "b");
    });
    await recorder.settle("side", "mv_2");

    await undoTurns(turns, "side", ["mv_2"]);
    expect(existsSync(file(turns, "b.md"))).toBe(false);
    expect(existsSync(file(turns, "x.md"))).toBe(false);
    expect(await gitHead(turns.workspace)).toBe(start);
  });

  test("reply versions follow merged tool loops", () => {
    const toolUse: Message = { ...reply("mv_a"), content_blocks: [{ type: "tool_use", id: "t1", name: "read", input: {} }] };
    const toolResult: Message = { msg_id: "m_r", role: "user", content: "", images: [], content_blocks: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }], timestamp: "", version: "mv_r" };
    expect(replyVersions([toolUse, toolResult, reply("mv_b")])).toEqual(["mv_b"]);
  });

  test("prune keeps the records of every version still in the conversation, not only its replies'", async () => {
    const turns = setup();
    await turn(turns, "mv_asked", () => write(turns, "1.md", "1\n"));
    await turn(turns, "mv_gone", () => write(turns, "2.md", "2\n"));
    await pruneTurns(turns, "main", [said("mv_asked")]);
    expect(await recordedTurns(turns, "main", ["mv_asked", "mv_gone"])).toEqual(["mv_asked"]);
  });

  test("tool calls a reply runs side by side are recorded as one", async () => {
    const turns = setup();
    const recorder = new WorkspaceRecorder(turns);
    const both = Promise.withResolvers<void>();
    let started = 0;
    const call = async (name: string): Promise<void> => {
      await recorder.track(async () => {
        write(turns, `${name}.md`, `${name}\n`);
        started += 1;
        if (started === 2) both.resolve();
        await both.promise;
      });
    };
    await Promise.all([call("a"), call("b")]);
    await recorder.settle("main", "mv_1");
    expect(await undoTurns(turns, "main", ["mv_1"])).toEqual({ restored: ["a.md", "b.md"], skipped: [] });
  });

  test("undoing a reply leaves a file written by another reply whose tool call started first and ended during its own", async () => {
    const turns = setup();
    write(turns, "a.md", "a0\n");
    const first = new WorkspaceRecorder(turns);
    const second = new WorkspaceRecorder(turns);
    const release = Promise.withResolvers<void>();
    const earlier = first.track(async () => {
      await release.promise;
      write(turns, "a.md", "a1 from the other thread\n");
    });
    await second.track(async () => {
      release.resolve();
      await earlier;
      write(turns, "b.md", "b\n");
    });
    await first.settle("side", "mv_1");
    await second.settle("main", "mv_2");

    expect((await undoTurns(turns, "main", ["mv_2"])).skipped).toContain("a.md");
    expect(read(turns, "a.md")).toBe("a1 from the other thread\n");
  });

  test("a reply lets go of the writers its tool call overlapped once it has finished, while later ones still run", async () => {
    const turns = setup();
    const first = new WorkspaceRecorder(turns);
    const second = new WorkspaceRecorder(turns);
    const secondStarted = Promise.withResolvers<void>();
    const secondGoes = Promise.withResolvers<void>();
    const thirdGoes = Promise.withResolvers<void>();
    let secondCall: Promise<void> = Promise.resolve();
    let firstClosed: Promise<unknown> = Promise.resolve();
    const writer = await (async () => {
      const owner = {};
      await first.track(async () => {
        const written = await withWriteWindow(turns, owner, async () => ({ value: undefined, paths: [], head: false }));
        firstClosed = written.foreign();
        secondCall = second.track(async () => {
          secondStarted.resolve();
          await secondGoes.promise;
        });
        await secondStarted.promise;
      });
      return new WeakRef(owner);
    })();
    await firstClosed;
    const third = withWriteWindow(turns, {}, async () => {
      await thirdGoes.promise;
      return { value: undefined, paths: [], head: false };
    });
    secondGoes.resolve();
    await secondCall;
    try {
      await until(() => {
        Bun.gc(true);
        return writer.deref() === undefined;
      }, "the finished writer to be let go", 3_000);
    } finally {
      thirdGoes.resolve();
      await third;
      await first.settle("main", "mv_1");
      await second.settle("side", "mv_2");
    }
  });

  test("undoing a reply that deleted a file while another reply wrote puts the file back, leaving no index files behind", async () => {
    const turns = setup();
    write(turns, "doomed.md", "keep me\n");
    write(turns, "b.md", "b0\n");
    const first = new WorkspaceRecorder(turns);
    const second = new WorkspaceRecorder(turns);
    await first.track(async () => {
      rmSync(file(turns, "doomed.md"));
      await second.track(async () => write(turns, "b.md", "b1 from the other thread\n"));
    });
    await first.settle("main", "mv_1");
    await second.settle("side", "mv_2");

    expect(await undoTurns(turns, "main", ["mv_1"])).toEqual({ restored: ["doomed.md"], skipped: ["b.md"] });
    expect(read(turns, "doomed.md")).toBe("keep me\n");
    expect(read(turns, "b.md")).toBe("b1 from the other thread\n");
    expect(readdirSync(turns.repo).filter((name) => name.startsWith("index."))).toEqual([]);
  });

  test("a repository a reply made inside the workspace is left alone by undo, and reported as skipped", async () => {
    const turns = setup();
    await turn(turns, "mv_1", () => {
      write(turns, "vendor/lib/code.md", "code\n");
      const lib = file(turns, "vendor/lib");
      execFileSync("git", ["init", "--quiet"], { cwd: lib });
      execFileSync("git", ["add", "-A"], { cwd: lib });
      execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-m", "lib"], { cwd: lib });
      write(turns, "notes.md", "n\n");
    });
    expect(await undoTurns(turns, "main", ["mv_1"])).toEqual({ restored: ["notes.md"], skipped: ["vendor/lib"] });
    expect(read(turns, "vendor/lib/code.md")).toBe("code\n");
    expect(existsSync(file(turns, "notes.md"))).toBe(false);
  });

  test("a file the workspace tells git to ignore, and one outside the workspace, stay as the reply left them", async () => {
    const turns = setup();
    write(turns, ".gitignore", "*.log\n");
    write(turns, "beds.log", "dry\n");
    const outside = "../outside.md";
    write(turns, outside, "dry\n");
    await turn(turns, "mv_1", () => {
      for (const path of ["beds.log", outside, "notes.md"]) write(turns, path, "watered\n");
    });
    expect(await undoTurns(turns, "main", ["mv_1"])).toEqual({ restored: ["notes.md"], skipped: [] });
    expect([read(turns, "beds.log"), read(turns, outside)]).toEqual(["watered\n", "watered\n"]);
  });

  test("snapshots of a committed workspace are commits by shore at the epoch, labelled with HEAD and its branch", async () => {
    const { turns, start } = await startedRepo();
    await turn(turns, "mv_1", () => write(turns, "a.md", "a\n"));
    const ref = `refs/turns/${Buffer.from("main", "utf8").toString("hex")}/mv_1/0/before`;
    const snapshot = execFileSync("git", ["--git-dir", turns.repo, "cat-file", "-p", ref], { encoding: "utf8" }).split("\n");
    expect(snapshot).toContain("author shore <shore@shore.local> 0 +0000");
    expect(snapshot).toContain("committer shore <shore@shore.local> 0 +0000");
    expect(snapshot).toContain(`${required(start)} ${gitIn(turns, "symbolic-ref", "HEAD")}`);
  });

  test("undoing a turn in a workspace without git says nothing about HEAD", async () => {
    const turns = setup();
    await turn(turns, "mv_1", () => write(turns, "a.md", "a\n"));
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([]);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
  });

  test("undoing a reply in a detached HEAD moves HEAD back", async () => {
    const { turns, start } = await startedRepo();
    gitIn(turns, "checkout", "--quiet", "--detach");
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([]);
    expect(await gitHead(turns.workspace)).toBe(start);
  });

  test("undoing a reply that made the workspace's first commit leaves HEAD alone, and says so", async () => {
    const turns = setup();
    await ensureWorkspaceGitRepo(turns.workspace);
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "first");
    });
    const first = await gitHead(turns.workspace);
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "the workspace had no commits on one side of the reply")]);
    expect(await gitHead(turns.workspace)).toBe(first);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
  });

  test("undoing a reply that switched branches leaves HEAD alone, and says so", async () => {
    const { turns } = await startedRepo();
    await turn(turns, "mv_1", () => {
      gitIn(turns, "checkout", "--quiet", "-b", "side");
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    const moved = await gitHead(turns.workspace);
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "the reply switched branches")]);
    expect(await gitHead(turns.workspace)).toBe(moved);
  });

  test("undoing a reply's commit after another branch was checked out leaves HEAD alone, and says so", async () => {
    const { turns } = await startedRepo();
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    const committed = await gitHead(turns.workspace);
    gitIn(turns, "checkout", "--quiet", "-b", "elsewhere");
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "a different branch is checked out now")]);
    expect(await gitHead(turns.workspace)).toBe(committed);
  });

  test("undoing a reply's commit once the workspace's repository is gone puts its files back and says HEAD can't be read", async () => {
    const { turns } = await startedRepo();
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    rmSync(file(turns, ".git"), { recursive: true });
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "HEAD can't be read")]);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
  });

  test("undoing a reply whose commits were since thrown away leaves HEAD alone, and says so", async () => {
    const { turns, start } = await startedRepo();
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    gitIn(turns, "reset", "--quiet", "--hard", required(start));
    gitIn(turns, "reflog", "expire", "--expire=now", "--all");
    gitIn(turns, "gc", "--quiet", "--prune=now");
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "the reply's commits are gone")]);
    expect(await gitHead(turns.workspace)).toBe(start);
  });

  test("undoing a pushed commit for a character git won't commit as leaves HEAD alone, and says so", async () => {
    const started = setup();
    const turns: WorkspaceTurns = { ...started, name: "" };
    const remote = `${turns.workspace}-remote.git`;
    execFileSync("git", ["init", "--quiet", "--bare", remote]);
    await ensureWorkspaceGitRepo(turns.workspace);
    write(turns, "SOUL.md", "soul\n");
    await gitCommitAll(turns.workspace, "Ada", "start");
    gitIn(turns, "remote", "add", "origin", remote);
    gitIn(turns, "push", "--quiet", "--set-upstream", "origin", "HEAD");
    await turn(turns, "mv_1", () => {
      write(turns, "SOUL.md", "changed\n");
      gitIn(turns, "-c", "user.name=Ada", "-c", "user.email=ada@shore.local", "commit", "--quiet", "-am", "new soul");
      gitIn(turns, "push", "--quiet");
    });
    const pushed = await gitHead(turns.workspace);
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "git commit-tree failed")]);
    expect(await gitHead(turns.workspace)).toBe(pushed);
  });

  test("undoing a reply's commit while the workspace's index is locked leaves HEAD alone, and says so", async () => {
    const { turns } = await startedRepo();
    await turn(turns, "mv_1", () => {
      write(turns, "a.md", "a\n");
      gitIn(turns, "add", "-A");
      commit(turns, "a");
    });
    const committed = await gitHead(turns.workspace);
    writeFileSync(file(turns, ".git/index.lock"), "");
    expect(await warningsFrom(() => undoTurns(turns, "main", ["mv_1"]))).toEqual([leftHeadAlone(turns, "git reset failed")]);
    expect(await gitHead(turns.workspace)).toBe(committed);
  });

  test("undoing a reply keeps HEAD where another writer that failed partway left it", async () => {
    const { turns } = await startedRepo();
    const recorder = new WorkspaceRecorder(turns);
    await recorder.track(async () => {
      write(turns, "a.md", "a\n");
      await withWriteWindow(turns, {}, async () => {
        write(turns, "b.md", "b\n");
        gitIn(turns, "add", "b.md");
        commit(turns, "b");
        throw new Error("gave up");
      }).catch(() => undefined);
    });
    await recorder.settle("main", "mv_1");
    const committed = await gitHead(turns.workspace);

    await undoTurns(turns, "main", ["mv_1"]);
    expect(existsSync(file(turns, "a.md"))).toBe(false);
    expect(await gitHead(turns.workspace)).toBe(committed);
  });

  test("a history with a stale config lock still records turns", async () => {
    const turns = setup();
    await turn(turns, "mv_1", () => write(turns, "a.md", "a\n"));
    writeFileSync(join(turns.repo, "config.lock"), "");
    await turn(turns, "mv_2", () => write(turns, "b.md", "b\n"));
    expect(await recordedTurns(turns, "main", ["mv_1", "mv_2"])).toEqual(["mv_1", "mv_2"]);
  });

  test("a history that can't be made says why, and records nothing", async () => {
    const turns = setup();
    mkdirSync(dirname(dirname(turns.repo)), { recursive: true });
    writeFileSync(dirname(turns.repo), "not a folder");
    const warned = await warningsFrom(() => turn(turns, "mv_1", () => write(turns, "a.md", "a\n")));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toStartWith(`shore: workspace turn history unavailable for ${turns.workspace}: git init failed: `);
    expect(await recordedTurns(turns, "main", ["mv_1"])).toEqual([]);
  });

  test("an isolated character's history is kept in its user's home, and one whose user has no home has none", async () => {
    daemonCapabilities(CAN_SWITCH_USERS);
    const home = mkdtempSync(join(tmpdir(), "shore-turns-home-"));
    ownUserAs("ada", home);
    const tools = { user: "ada", passEnv: [], noNewPrivs: true, checkLimitMs: 60_000 };
    expect(await isolatedTurnsRepo(new CharacterWorkspace(home, tools), "Ada")).toBe(join(home, ".cache", "shore", "workspace-turns", "Ada.git"));
    ownUserAs("ada", undefined);
    const refused = await isolatedTurnsRepo(new CharacterWorkspace(home, tools), "Ada").then(() => undefined, (error: unknown) => error);
    expect((refused as Error).message).toBe("ada has no home directory to keep workspace history in");
  });
});
