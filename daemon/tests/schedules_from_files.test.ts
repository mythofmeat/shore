import { afterAll, afterEach, expect, setSystemTime, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { changePresence } from "../src/autonomy/presence.ts";
import { readScheduleFile } from "../src/autonomy/schedule_file.ts";
import type { AppConfig } from "../src/config/app.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { restoreTestEnv } from "./support/env.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";
import { MINUTE, T0, at, firedOf, textOf, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

function schedule(settings: readonly string[], text = ""): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

async function put(folder: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), content);
}

async function git(folder: string, ...args: string[]): Promise<void> {
  const child = Bun.spawn(["git", "-c", "init.defaultBranch=main", ...args], { cwd: folder, stdout: "ignore", stderr: "ignore" });
  expect(await child.exited).toBe(0);
}

async function listed(runtime: ShoreRuntime): Promise<{ names: string[]; files: string[]; problems: string[] }> {
  const view = await runtime.triggers.view("ada");
  return { names: view.triggers.map((each) => each.trigger.name), files: view.triggers.map((each) => each.trigger.file), problems: view.problems };
}

const CHORE = schedule(["every: 10m", "wake: false", "check: echo ran"]);

test("a schedule in a markdown file wakes the character with the file's text and what its check printed, and the check runs in the file's folder with the schedule's name", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "garden/garden-check.md", schedule(["every: 10m", 'check: printf "%s|%s|" "$SHORE_SCHEDULE" "$(basename "$PWD")"; ls'], "Look at the beds."));
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    expect(script.wakes).toHaveLength(0);
    await runtime.autonomy.runDue();

    const woken = textOf(script.wakes[0] as SidecarRequest);
    expect(woken).toContain('[Your schedule "garden-check" came due at Friday 2026-10-30 · ');
    expect(woken).toContain(" PM, and its check printed: garden-check|garden|garden-check.md]\n\n[This is its file, `garden/garden-check.md`:]\n\nLook at the beds.");
    expect(await runtime.triggers.view("ada")).toMatchObject({ enabled: true, problems: [], triggers: [{ fired: 1, lastFiredAt: T0 + 11 * MINUTE, trigger: { name: "garden-check", file: "garden/garden-check.md" } }] });
    expect(script.wakes[0]?.context?.thread).toBe("garden-check");
  }, withTriggers);
});

test("TRIGGERS.toml is a file like any other: nothing in it runs", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await writeFile(join(workspace, "TRIGGERS.toml"), '[tide]\nevery = "10m"\nreason = "the tide is out"\n');
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    expect(script.wakes).toHaveLength(0);
    expect(await listed(runtime)).toEqual({ names: [], files: [], problems: [] });
  }, withTriggers);
});

test("a file with a mistake is named with what is wrong, and the other schedules keep running", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "wrong.md", schedule(["every: soon"], "Text."));
    await put(workspace, "both.md", schedule(["every: 1h", "at: 08:00"], "Text."));
    await put(workspace, "unquoted.md", "---\nscheduled:\n  every: 1h\n  check: echo a: b\n---\nText.\n");
    await put(workspace, "notes.md", "---\ntitle: Notes\n---\nscheduled: nothing here is a schedule\n");
    await put(workspace, "right.md", CHORE);
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    const found = await listed(runtime);
    expect(found.names).toEqual(["right"]);
    expect(found.problems).toEqual([
      "`both.md`: It needs one of `every`, `at`, `when` and `follows`, and only one.",
      "`unquoted.md`: Its frontmatter isn't valid YAML at line 4: Unexpected token. A value with `: ` or ` #` in it needs quotes.",
      "`wrong.md`: `every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`.",
    ]);
    expect(await firedOf(runtime, "right")).toBe(1);
  }, withTriggers);
});

test("files that share a name, capital letters aside, all stop and each names the others, and the schedule goes on with its count once one is left", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "mail.md", CHORE);
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "mail")).toBe(1);

    await put(workspace, "a/mail.md", CHORE);
    await put(workspace, "b/Mail.md", CHORE);
    at(21);
    await runtime.triggers.tick();
    expect(await listed(runtime)).toEqual({
      names: [],
      files: [],
      problems: [
        "`a/mail.md`: `mail` is also the name of `b/Mail.md` and `mail.md`, so none of them runs. Give each its own `name`.",
        "`b/Mail.md`: `Mail` is also the name of `a/mail.md` and `mail.md`, so none of them runs. Give each its own `name`.",
        "`mail.md`: `mail` is also the name of `a/mail.md` and `b/Mail.md`, so none of them runs. Give each its own `name`.",
      ],
    });
    expect(await firedOf(runtime, "mail")).toBeUndefined();

    await rm(join(workspace, "a"), { recursive: true });
    await rm(join(workspace, "b"), { recursive: true });
    at(31);
    await runtime.triggers.tick();
    expect(await listed(runtime)).toEqual({ names: ["mail"], files: ["mail.md"], problems: [] });
    expect(await firedOf(runtime, "mail")).toBe(2);
  }, withTriggers);
});

test("a schedule keeps its count and its place in time when its file is moved, and while its file is half-written", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "mail.md", CHORE);
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "mail")).toBe(1);

    await mkdir(join(workspace, "notes"));
    await rename(join(workspace, "mail.md"), join(workspace, "notes", "mail.md"));
    at(12);
    await runtime.triggers.tick();
    at(21);
    await runtime.triggers.tick();
    expect(await listed(runtime)).toEqual({ names: ["mail"], files: ["notes/mail.md"], problems: [] });
    expect(await firedOf(runtime, "mail")).toBe(2);

    await put(workspace, "notes/mail.md", "---\nscheduled:\n  every: 10m\n  wake: false\n  check: echo a: b\n---\n");
    at(22);
    await runtime.triggers.tick();
    expect((await listed(runtime)).names).toEqual([]);
    await put(workspace, "notes/mail.md", CHORE);
    at(31);
    await runtime.triggers.tick();
    expect(await firedOf(runtime, "mail")).toBe(3);
  }, withTriggers);
});

test("in a workspace that is a repository, a file git ignores, a file inside a clone and a link to a file are not schedules, and a file not yet committed is", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await say("hello");
    await git(workspace, "init", "--quiet");
    await put(workspace, ".gitignore", "scratch/\n");
    await put(workspace, "scratch/ignored.md", CHORE);
    await put(workspace, "clone/inside.md", CHORE);
    await git(join(workspace, "clone"), "init", "--quiet");
    await put(workspace, "new.md", CHORE);
    await put(workspace, "garden/README.md", CHORE);
    await symlink(join(workspace, "new.md"), join(workspace, "link.md"));
    expect(await listed(runtime)).toEqual({ names: ["garden", "new"], files: ["garden/README.md", "new.md"], problems: [] });
  }, withTriggers);
});

test("in a workspace that is no repository, hidden folders, repositories inside and links are left out", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await say("hello");
    const inRepository = Bun.spawn(["git", "-C", workspace, "rev-parse", "--is-inside-work-tree"], { stdout: "ignore", stderr: "ignore" });
    expect(await inRepository.exited).not.toBe(0);
    await put(workspace, ".hidden/secret.md", CHORE);
    await put(workspace, "clone/inside.md", CHORE);
    await git(join(workspace, "clone"), "init", "--quiet");
    await put(workspace, "deep/er/still.md", CHORE);
    await symlink(join(workspace, "deep", "er", "still.md"), join(workspace, "link.md"));
    await symlink(join(workspace, "deep"), join(workspace, "also"));
    expect(await listed(runtime)).toEqual({ names: ["still"], files: ["deep/er/still.md"], problems: [] });
  }, withTriggers);
});

test("`scheduled:` has to start its line, a file Shore can't read is left out, and a repository with no schedule in it has none", async () => {
  const flow = "---\n{scheduled: {every: 10m, wake: false, check: echo ran}}\n---\n";
  expect(readScheduleFile(new Texts(), "flow.md", flow).kind).toBe("schedule");
  await withCharacter(async ({ runtime, workspace, say }) => {
    await say("hello");
    await put(workspace, "flow.md", flow);
    await put(workspace, "locked.md", CHORE);
    await chmod(join(workspace, "locked.md"), 0o000);
    await put(workspace, "open.md", CHORE);
    expect(await listed(runtime)).toEqual({ names: ["open"], files: ["open.md"], problems: [] });
  }, withTriggers);

  await withCharacter(async ({ runtime, workspace, say }) => {
    await say("hello");
    await git(workspace, "init", "--quiet");
    await put(workspace, "notes.md", "# Notes\n");
    expect(await listed(runtime)).toEqual({ names: [], files: [], problems: [] });
    await put(workspace, "chore.md", CHORE);
    expect(await listed(runtime)).toEqual({ names: ["chore"], files: ["chore.md"], problems: [] });
  }, withTriggers);
});

test("a folder the user lists is looked in too, its check runs there, and a folder that isn't there is said once", async () => {
  const outside = await mkdtemp(testTmp("shore-schedules-outside-"));
  await put(outside, "boat/README.md", schedule(["every: 10m", "wake: false", 'check: basename "$PWD" > ran-in; echo ran']));
  const configure = (app: AppConfig): void => {
    withTriggers(app);
    app.wakes.folders = [outside, join(outside, "missing")];
  };
  await withCharacter(async ({ runtime, say }) => {
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    expect(await listed(runtime)).toEqual({ names: ["boat"], files: [join(outside, "boat", "README.md")], problems: [`Shore can't look in ${join(outside, "missing")}: there is no such folder.`] });
    expect(await firedOf(runtime, "boat")).toBe(1);
    expect(await readFile(join(outside, "boat", "ran-in"), "utf8")).toBe("boat\n");
  }, configure);
});

test("a listed folder that is a bare repository is looked through like a folder with none, hidden folders left out, one git can't list is said, and one walked only in part gives the files it reached", async () => {
  const outside = await mkdtemp(testTmp("shore-schedules-bare-"));
  await git(outside, "init", "--quiet", "--bare", "bare");
  await git(outside, "init", "--quiet", "broken");
  await put(outside, "broken/lamp.md", CHORE);
  await git(join(outside, "broken"), "config", "grep.patternType", "nonsense");
  await put(outside, "bare/boat.md", CHORE);
  await put(outside, "bare/.hidden/secret.md", CHORE);
  await put(outside, "shut/open.md", CHORE);
  await put(outside, "shut/locked/inside.md", CHORE);
  await chmod(join(outside, "shut", "locked"), 0o000);
  try {
    await withCharacter(async ({ runtime, say }) => {
      await say("hello");
      expect(await listed(runtime)).toEqual({ names: ["boat", "open"], files: [join(outside, "bare", "boat.md"), join(outside, "shut", "open.md")], problems: [
        `Shore can't look in ${join(outside, "broken")}: git couldn't list its files: fatal: bad grep.patterntype argument: nonsense.`,
      ] });
    }, (app) => {
      withTriggers(app);
      app.wakes.folders = [join(outside, "bare"), join(outside, "broken"), join(outside, "shut")];
    });
  } finally {
    await chmod(join(outside, "shut", "locked"), 0o700);
  }
});

test("a check on any schedule is told which statuses went on and off since it last ran", async () => {
  await withCharacter(async ({ runtime, workspace, data, say }) => {
    await put(workspace, "watch.md", schedule(["every: 10m", "wake: false", 'check: printf "+%s -%s;" "$SHORE_USER_STATUSES_ADDED" "$SHORE_USER_STATUSES_REMOVED" >> seen']));
    await say("hello");
    at(1);
    await runtime.triggers.tick();
    at(11);
    await runtime.triggers.tick();
    changePresence(data, { on: ["asleep"] }, T0 + 12 * MINUTE);
    at(21);
    await runtime.triggers.tick();
    at(31);
    await runtime.triggers.tick();
    changePresence(data, { off: ["asleep"] }, T0 + 32 * MINUTE);
    at(41);
    await runtime.triggers.tick();
    expect(await readFile(join(workspace, "seen"), "utf8")).toBe("+ -;+asleep -;+ -;+ -asleep;");
    expect(basename(workspace)).toBe("workspace");
  }, withTriggers);
});
