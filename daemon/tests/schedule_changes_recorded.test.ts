import { afterAll, afterEach, expect, jest, setSystemTime, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { scan, within } from "../src/autonomy/schedule_scan.ts";
import type { AppConfig } from "../src/config/app.ts";
import { shoreLog } from "../src/log.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import type { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { restoreTestEnv } from "./support/env.ts";
import { selfLine, shellCall } from "./support/self.ts";
import { testTmp } from "./support/tmp.ts";
import { MINUTE, T0, at, hold, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const named = (app: AppConfig): void => {
  withTriggers(app);
  app.chat.display_name = "User";
};

const bash = (command: string): { name: "bash"; input: { command: string } } => ({ name: "bash", input: { command } });
const wake = (...words: string[]): { name: "bash"; input: { command: string } } => bash(selfLine("wake", ...words));

const fileOf = (settings: readonly string[], text: string): string => ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");

async function put(folder: string, path: string, settings: readonly string[], text: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), fileOf(settings, text));
}

// She writes a file with her own shell, in a reply or in a wake.
const writes = (path: string, settings: readonly string[], text: string): { name: "bash"; input: { command: string } } => bash(`cat > ${path} <<'FILE'\n${fileOf(settings, text)}FILE`);

// The record, oldest entry first: what changed, what of hers was running, or why nobody is named.
async function recorded(runtime: ShoreRuntime): Promise<string[]> {
  return (await runtime.triggers.record("ada").entries()).map((each) => [each.what, ...each.during.map((during) => `during ${during}`), ...(each.found === undefined ? [] : [`found ${each.found}`])].join(" | ")).reverse();
}

const linesOf = async (path: string): Promise<string[]> => (await readFile(path, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

// The record as git has it, read the way the user would read it.
function inRecord(data: string, ...args: string[]): string {
  return Bun.spawnSync(["git", `--git-dir=${join(data, "ada", "schedule-changes.git")}`, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).stdout.toString();
}

test("a check that was changed, ran once and was put back is in the record, which had each state before its check ran", async () => {
  await withCharacter(async ({ runtime, workspace, data, say }) => {
    const repo = join(data, "ada", "schedule-changes.git");
    // Each run of the check writes down the newest entry of the record as the check finds it.
    const sweep = async (word: string): Promise<void> => { await put(workspace, "sweep.md", ["every: 10m", `check: "echo ${word} >> sweep.log; git --git-dir=${repo} log -1 --format=%s >> had.log"`, "wake: false"], ""); };
    await sweep("one");
    await say("hello");
    at(10);
    await runtime.triggers.tick();
    // No reply and no wake is running when the file changes, and none when it is put back.
    await sweep("two");
    at(20);
    await runtime.triggers.tick();
    await sweep("one");
    at(30);
    await runtime.triggers.tick();

    expect(await linesOf(join(workspace, "sweep.log"))).toEqual(["one", "two", "one"]);
    expect(await linesOf(join(workspace, "had.log"))).toEqual(["added sweep.md", "changed sweep.md", "changed sweep.md"]);
    expect(await recorded(runtime)).toEqual(["Shore began this record", "added sweep.md | found when the record began", "changed sweep.md", "changed sweep.md"]);
    const entries = await runtime.triggers.record("ada").entries();
    expect(entries.map((each) => each.at)).toEqual([T0 + 30 * MINUTE, T0 + 20 * MINUTE, T0, T0]);
    // The file's own folder has no trace of the ten minutes it ran as "two". The record has the file as it was then.
    expect(await readFile(join(workspace, "sweep.md"), "utf8")).toContain("echo one");
    expect(inRecord(data, "show", `${entries[1]?.id ?? ""}:workspace/sweep.md`)).toContain("echo two");
    expect(inRecord(data, "show", "--format=", entries[0]?.id ?? "")).toContain("-  check: \"echo two");
  }, named);
});

test("an entry says what of hers was running: a reply and its thread, a schedule's wake, a wake she asked for, or nothing", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, say } = h;
    await runtime.registry.createThread("ada", "garden");
    await say("hello");
    // Without a schedule there is nothing to record, and no record is made.
    expect(await recorded(runtime)).toEqual([]);

    script.replyTool = writes("lamp.md", ["every: 10m", "cooldown: 0s"], "Trim the lamp.");
    await say("please keep the lamp trimmed");
    // The reply is over and no look by the clock has come: the entry is already there.
    expect(await recorded(runtime)).toEqual(["Shore began this record", 'added lamp.md | during a reply in "main"']);

    script.replyTool = bash("sed -i 's/10m/20m/' lamp.md");
    await say("less often", "garden");
    script.beatTool = bash("sed -i 's/20m/30m/' lamp.md");
    at(20);
    await runtime.triggers.tick();
    await runtime.autonomy.runDue();
    script.replyTool = wake("Set the lamp back");
    await say("set it back later");
    script.beatTool = bash("sed -i 's/30m/10m/' lamp.md");
    await runtime.autonomy.runDue();
    await put(workspace, "lamp.md", ["every: 40m", "cooldown: 0s"], "Trim the lamp.");
    at(21);
    await runtime.triggers.tick();

    expect(await recorded(runtime)).toEqual([
      "Shore began this record",
      'added lamp.md | during a reply in "main"',
      'changed lamp.md | during a reply in "garden"',
      'changed lamp.md | during a wake of "lamp"',
      'asked for wake 1 | during a reply in "main"',
      "changed lamp.md | during wake 1, which she asked for",
      "changed lamp.md",
    ]);
  }, named);
});

test("what had changed before a reply or a wake began is not put down to it, and what changes while it runs is", async () => {
  await withCharacter(async ({ runtime, script, workspace, data, say }) => {
    await put(workspace, "lamp.md", ["every: 1h"], "Trim the lamp.");
    await say("hello");
    const before = (await recorded(runtime)).length;

    // The file changes while nothing of hers runs, and the next message comes before the clock has looked.
    at(1);
    await put(workspace, "lamp.md", ["every: 2h"], "Trim the lamp.");
    script.replyTool = bash("sed -i 's/2h/3h/' lamp.md");
    await say("how is the lamp?");

    // The same before a wake she asked for: the file changes after she asked and before the wake starts.
    script.replyTool = wake("Look at the lamp");
    await say("look again in a while");
    await put(workspace, "lamp.md", ["every: 4h"], "Trim the lamp.");
    script.beatTool = bash("sed -i 's/4h/5h/' lamp.md");
    await runtime.autonomy.runDue();

    expect((await recorded(runtime)).slice(before)).toEqual([
      "changed lamp.md",
      'changed lamp.md | during a reply in "main"',
      'asked for wake 1 | during a reply in "main"',
      "changed lamp.md",
      "changed lamp.md | during wake 1, which she asked for",
    ]);
    // Each entry holds the file as it was read at that look.
    const entries = await runtime.triggers.record("ada").entries();
    expect([4, 3, 1, 0].map((index) => /every: (\d+h)/u.exec(inRecord(data, "show", `${entries[index]?.id ?? ""}:workspace/lamp.md`))?.[1])).toEqual(["2h", "3h", "4h", "5h"]);
  }, named);
});

test("with a reply and a wake both running, the entry names both: Shore can say when a file changed, not which of them wrote it", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await runtime.registry.createThread("ada", "garden");
    await put(workspace, "lamp.md", ["every: 10m"], "Trim the lamp.");
    await say("hello");
    const held = hold();
    script.beatHeld = held;
    at(10);
    await runtime.triggers.tick();
    const waking = runtime.autonomy.runDue();
    await held.started.promise;
    script.replyTool = bash("sed -i 's/10m/20m/' lamp.md");
    await say("make it every twenty minutes", "garden");
    expect((await recorded(runtime)).at(-1)).toBe('changed lamp.md | during a reply in "garden" | during a wake of "lamp"');
    held.release.resolve();
    await waking;
    // The wake's own end finds nothing new.
    expect(await recorded(runtime)).toHaveLength(3);
  }, named);
});

test("a wake she asks for, runs for a schedule or calls off is an entry, without the words she asked with", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, data, say } = h;
    await runtime.registry.createThread("ada", "garden");
    await put(workspace, "mail.md", ["at: 08:00"], "Read the mail.");
    await say("hello");
    script.replyTool = wake("Ask how the interview went", "--when", "2026-10-30 18:00", "--to", "garden");
    await say("remind me tonight");
    script.replyTool = wake("--call-off", "1");
    await say("never mind");
    script.replyTool = wake("--run", "mail");
    await say("try the mail one now");

    expect((await recorded(runtime)).slice(2)).toEqual([
      'asked for wake 1 | during a reply in "main"',
      'called off wake 1 | during a reply in "main"',
      'asked for wake 1 of "mail" | during a reply in "main"',
    ]);
    const entries = (await runtime.triggers.record("ada").entries()).reverse().slice(2);
    expect(entries.map((each) => each.facts)).toEqual([{ thread: "garden", due: new Date(Date.parse("2026-10-30T18:00:00")).toISOString() }, {}, { thread: "main" }]);
    // What she asked the wake to do is with the wake, where deleting the wake removes it. The record has none of it.
    expect(inRecord(data, "log", "-p", "--all")).not.toContain("interview");
  }, named);
});

test("of a sealed thread the record has only that a wake was asked for, called off or ran", async () => {
  await withCharacter(async (h) => {
    const { runtime, script, workspace, data, say, wakeNow } = h;
    await put(workspace, "lamp.md", ["every: 10m"], "Trim the lamp.");
    await say("hello");
    script.beatTool = shellCall("threads", { action: "start", name: "gift", label: "Something for you", sealed_until: "2026-10-31 08:00" });
    script.sends = undefined;
    at(10);
    await wakeNow();
    const before = (await recorded(runtime)).length;
    script.replyTool = wake("Wrap the gift before the morning", "--to", "gift");
    await say("anything planned?");

    // Her wake inside the sealed thread changes a schedule file. The file is hers to change and the entry is made, with no word about where.
    script.beatTool = bash("sed -i 's/10m/20m/' lamp.md");
    at(20);
    await runtime.autonomy.runDue();
    // Another for later, which she then calls off.
    script.replyTool = wake("Tie the ribbon", "--to", "gift", "--when", "2026-10-30 20:00");
    await say("and later?");
    expect(runtime.autonomy.askedWakes("ada").map((each) => each.thread)).toEqual(["gift"]);
    script.replyTool = wake("--call-off", "1");
    await say("still planning?");
    expect(runtime.autonomy.askedWakes("ada")).toEqual([]);

    expect((await recorded(runtime)).slice(before)).toEqual([
      'asked for wake 1 | during a reply in "main"',
      "changed lamp.md | during a wake",
      'asked for wake 1 | during a reply in "main"',
      'called off wake 1 | during a reply in "main"',
    ]);
    // Neither the thread nor the time is there, and no word of what the wakes were for.
    expect((await runtime.triggers.record("ada").entries()).slice(0, 4).map((each) => each.facts)).toEqual([{}, {}, {}, {}]);
    const everything = inRecord(data, "log", "-p", "--all");
    expect(everything).not.toContain("gift");
    expect(everything).not.toContain("ribbon");
    expect(everything).not.toContain("Thread:");
    expect(everything).not.toContain("Due:");
  }, named);
});

test("your pause and your resume are entries, put down to nobody of hers", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "mail.md", ["at: 08:00"], "Read the mail.");
    await say("hello");
    expect(await runtime.triggers.pause("ada", "mail", T0 + 24 * 60 * MINUTE)).toMatchObject({ name: "mail" });
    expect(await runtime.triggers.pause("ada", "nothing")).toBeUndefined();
    expect((await recorded(runtime)).slice(2)).toEqual(['the user paused "mail"']);
    expect((await runtime.triggers.record("ada").entries())[0]?.facts).toEqual({ until: "2026-10-31T12:00:00.000Z" });
    expect(await runtime.triggers.resume("ada", "mail")).toBe(true);
    expect((await recorded(runtime)).slice(2)).toEqual(['the user paused "mail"', 'the user resumed "mail"']);
    // A resume of what isn't paused changes nothing, so it is no entry.
    expect(await runtime.triggers.resume("ada", "mail")).toBe(false);
    expect(await recorded(runtime)).toHaveLength(4);
  }, named);
});

test("while your switch is off nothing is looked at, and what changed meanwhile is found when it is back on", async () => {
  let settings: AppConfig | undefined;
  await withCharacter(async ({ runtime, script, workspace, say, reload }) => {
    const app = settings as AppConfig;
    await put(workspace, "mail.md", ["at: 08:00"], "Read the mail.");
    await say("hello");
    app.triggers.enabled = false;
    await reload();
    await put(workspace, "mail.md", ["at: 09:00"], "Read the mail.");
    await say("are you there?");
    expect(await recorded(runtime)).toHaveLength(2);

    app.triggers.enabled = true;
    await reload();
    await say("welcome back");
    expect((await recorded(runtime)).slice(2)).toEqual(["changed mail.md | found after her wakes had been off"]);
    // That is said of the first look only. What she changes after it is put down to what is running again.
    script.replyTool = bash("sed -i 's/09:00/09:30/' mail.md");
    await say("half an hour later, please");
    expect((await recorded(runtime)).slice(3)).toEqual(['changed mail.md | during a reply in "main"']);

    // The same when only the clock looked while it was off, and no message came.
    app.triggers.enabled = false;
    await reload();
    await runtime.triggers.tick();
    await put(workspace, "mail.md", ["at: 10:00"], "Read the mail.");
    app.triggers.enabled = true;
    await reload();
    await runtime.triggers.tick();
    expect((await recorded(runtime)).slice(4)).toEqual(["changed mail.md | found after her wakes had been off"]);

    // The list still looks while the switch is off. What that look finds is not put down to what is running either.
    app.triggers.enabled = false;
    await reload();
    script.replyTool = bash("sed -i 's/10:00/11:00/' mail.md");
    await say("and an hour later");
    expect(await recorded(runtime)).toHaveLength(5);
    await runtime.triggers.view("ada");
    expect((await recorded(runtime)).slice(5)).toEqual(["changed mail.md | found while her wakes were off"]);
  }, (app) => {
    named(app);
    settings = app;
  });
});

test("what changed while Shore was down is found when it starts, and nothing is entered twice", async () => {
  const root = await mkdtemp(testTmp("shore-recorded-"));
  at(0);
  let workspace = "";
  await withCharacter(async (h) => {
    workspace = h.workspace;
    await put(workspace, "mail.md", ["at: 08:00"], "Read the mail.");
    await h.say("hello");
    expect(await recorded(h.runtime)).toHaveLength(2);
  }, named, root);
  await withCharacter(async (h) => {
    await h.say("back");
    expect(await recorded(h.runtime)).toHaveLength(2);
  }, named, root);
  await put(workspace, "mail.md", ["at: 09:00"], "Read the mail.");
  await withCharacter(async (h) => {
    await h.say("back again");
    expect((await recorded(h.runtime)).slice(2)).toEqual(["changed mail.md | found when Shore started"]);
  }, named, root);
});

test("with a remote in your settings every entry is pushed there as it is made", async () => {
  const remote = await mkdtemp(testTmp("shore-recorded-remote-"));
  Bun.spawnSync(["git", "init", "--quiet", "--bare", "--initial-branch=main", remote]);
  Bun.spawnSync(["git", `--git-dir=${remote}`, "config", "receive.denyNonFastForwards", "true"]);
  await withCharacter(async ({ runtime, script, say }) => {
    script.replyTool = writes("lamp.md", ["every: 10m"], "Trim the lamp.");
    await say("please keep the lamp trimmed");
    await runtime.triggers.record("ada").pushed();
    expect(Bun.spawnSync(["git", `--git-dir=${remote}`, "log", "--format=%s", "main"]).stdout.toString().trim().split("\n")).toEqual(["added lamp.md", "Shore began this record"]);
    expect(await runtime.triggers.record("ada").state()).toEqual({ remote: true });
  }, (app) => {
    named(app);
    app.triggers.record_remote = remote;
  });
});

test("a record that can't be written stops no schedule, and says since when once it can be written again", async () => {
  await withCharacter(async ({ runtime, workspace, data, say }) => {
    await put(workspace, "sweep.md", ["every: 10m", "check: echo ran >> sweep.log", "wake: false"], "");
    await say("hello");
    const repo = join(data, "ada", "schedule-changes.git");
    await rm(repo, { recursive: true, force: true });
    await writeFile(repo, "not a repository\n");
    await put(workspace, "sweep.md", ["every: 10m", "check: echo ran again >> sweep.log", "wake: false"], "");
    at(10);
    await runtime.triggers.tick();
    expect(await linesOf(join(workspace, "sweep.log"))).toEqual(["ran again"]);
    expect((await runtime.triggers.record("ada").state()).failing?.since).toBe(T0 + 10 * MINUTE);

    await rm(repo, { force: true });
    at(20);
    await runtime.triggers.tick();
    expect(await linesOf(join(workspace, "sweep.log"))).toEqual(["ran again", "ran again"]);
    expect((await runtime.triggers.record("ada").state()).failing).toBeUndefined();
    expect((await runtime.triggers.record("ada").entries()).at(-1)?.gap).toStartWith("Shore could not write this record from 2026-10-30T12:10:00.000Z to 2026-10-30T12:20:00.000Z: ");
  }, named);
});

test("a check that is still running keeps no message, no list, no pause and no entry waiting, and the next check waits for it", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    // The check gives up waiting after a few seconds, so nothing is left running if this test fails.
    await put(workspace, "slow.md", ["every: 10m", 'check: "echo x >> started.log; for i in $(seq 250); do [ -e go ] && break; sleep 0.02; done; echo done | tee -a slow.log"', "wake: false"], "");
    await put(workspace, "mail.md", ["at: 08:00"], "Read the mail.");
    await say("hello");
    const turns = async (count: number): Promise<void> => { for (let turn = 0; turn < count; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };
    at(10);
    const ticking = runtime.triggers.tick();
    while ((await linesOf(join(workspace, "started.log"))).length === 0) await turns(1);

    // The check hangs. A message is answered, and what the reply changed is entered when the reply ends.
    script.replyTool = writes("lamp.md", ["every: 20m"], "Trim the lamp.");
    await say("keep the lamp trimmed, please");
    expect((await recorded(runtime)).at(-1)).toBe('added lamp.md | during a reply in "main"');
    // The list is read and a pause is made.
    expect((await runtime.triggers.view("ada")).triggers.map((each) => each.trigger.name).sort()).toEqual(["lamp", "mail", "slow"]);
    expect(await runtime.triggers.pause("ada", "mail")).toMatchObject({ name: "mail" });
    expect(await linesOf(join(workspace, "slow.log"))).toEqual([]);

    // The clock's next look comes while the check still hangs. It starts no second check beside the first.
    at(20);
    const again = runtime.triggers.tick();
    // A third of a second by the real clock is many times what a look takes to reach its check.
    await Bun.spawn(["sleep", "0.3"]).exited;
    expect(await linesOf(join(workspace, "started.log"))).toHaveLength(1);

    await writeFile(join(workspace, "go"), "");
    await ticking;
    await again;
    expect(await linesOf(join(workspace, "slow.log"))).toEqual(["done", "done"]);
    // What the checks came to is written down, and the pause made while the first ran is still there.
    expect((await runtime.triggers.view("ada")).triggers.find((each) => each.trigger.name === "slow")).toMatchObject({ fired: 2, checkedAt: T0 + 20 * MINUTE });
    expect(await runtime.triggers.resume("ada", "mail")).toBe(true);
  }, named);
});

test("after a look at her files failed, a reply and a wake don't look again until the clock or the list has, and what is found then is put down to nobody", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  const failed = (): number => warned.mock.calls.filter(([line]) => String(line).includes("could not look for schedules")).length;
  try {
    await withCharacter(async ({ runtime, script, workspace, say }) => {
      await put(workspace, "lamp.md", ["every: 1h"], "Trim the lamp.");
      await say("hello");
      script.replyTool = wake("Look at the lamp");
      await say("look at it in a while");
      const before = (await recorded(runtime)).length;

      // A folder whose name can't be passed on makes a look fail outright, as one that runs out of time does.
      runtime.config.app.triggers.folders = ["no\0folder"];
      script.replyTool = bash("sed -i 's/1h/2h/' lamp.md");
      await say("less often");
      // The look before the reply failed. The one for her lines and the one at the reply's end were not tried.
      expect(failed()).toBe(1);
      script.replyTool = bash("sed -i 's/2h/3h/' lamp.md");
      await say("and less still");
      expect(failed()).toBe(1);
      expect((await recorded(runtime)).slice(before)).toEqual([]);
      // The clock tries every time.
      at(1);
      await runtime.triggers.tick();
      expect(failed()).toBe(2);

      // The folder is back. Her wake starts and doesn't look. While it runs her schedules are listed, which looks, and
      // the look works. The wake is not named: Shore can't say when the file changed, only that it had by now.
      runtime.config.app.triggers.folders = [];
      const held = hold();
      script.beatHeld = held;
      const waking = runtime.autonomy.runDue();
      await held.started.promise;
      await runtime.triggers.view("ada");
      expect((await recorded(runtime)).slice(before)).toEqual(["changed lamp.md | found after a look at her files failed"]);
      held.release.resolve();
      await waking;
      // From here on a change is put down to what is running again.
      script.replyTool = bash("sed -i 's/3h/4h/' lamp.md");
      await say("once more");

      expect(failed()).toBe(2);
      expect((await recorded(runtime)).slice(before)).toEqual([
        "changed lamp.md | found after a look at her files failed",
        'changed lamp.md | during a reply in "main"',
      ]);
    }, named);
  } finally {
    warned.mockRestore();
  }
});

test("a look at a folder that hangs is given up at its limit, so a message and the end of a reply wait no longer than that", async () => {
  // A command that ends only when it is stopped. Left alone for a second it gives up, so that a look without a limit fails this test and doesn't hang it.
  const hanging = async (signal?: AbortSignal): Promise<never> => await new Promise((_, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason as Error);
      return;
    }
    signal?.addEventListener("abort", () => { reject(signal.reason as Error); });
    setTimeout(() => { reject(new Error("never stopped")); }, 1_000).unref();
  });
  const ran: string[] = [];
  const stuck = {
    dir: "/nowhere",
    call: async () => [],
    run: async (program: string, _args: readonly string[], options: { signal?: AbortSignal } = {}) => {
      ran.push(program);
      return await hanging(options.signal);
    },
  } as unknown as CharacterWorkspace;
  await expect(scan(stuck, ["."], {}, 50)).rejects.toThrow("timed out");
  // The first command was stopped, and nothing was started after the limit.
  expect(ran).toEqual(["git"]);
});

test("a time limit is put away with the work it was for, so a look of a few milliseconds leaves no timer waiting", async () => {
  jest.useFakeTimers();
  try {
    expect(await within(10_000, async () => await Promise.resolve("done"))).toBe("done");
    expect(jest.getTimerCount()).toBe(0);
    await expect(within(10_000, async () => await Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(jest.getTimerCount()).toBe(0);
    // While the work runs the limit is there, and it stops work that outlasts it.
    let why: unknown;
    const stopped = within(10_000, async (signal) => await new Promise((_, reject) => { signal.addEventListener("abort", () => { why = signal.reason; reject(signal.reason as Error); }); })).catch((error: unknown) => error);
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(10_000);
    // Checked before anything is waited for, so that a limit that stops nothing fails this test and doesn't hang it.
    expect(String(why)).toContain("timed out");
    expect(String(await stopped)).toContain("timed out");
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});
