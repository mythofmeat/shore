import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Schedule } from "../src/autonomy/schedule_file.ts";
import { scan, type Known, type Scan } from "../src/autonomy/schedule_scan.ts";
import { list } from "../src/autonomy/schedule_status.ts";
import { CharacterTriggers } from "../src/autonomy/trigger_loop.ts";
import type { AppConfig } from "../src/config/app.ts";
import { shoreLog } from "../src/log.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { ShoreRuntime } from "../src/runtime.ts";
import { Texts } from "../src/texts/texts.ts";
import type { CharacterWorkspace } from "../src/tools/character_workspace.ts";
import { handleListTriggers } from "../src/tools/list_triggers.ts";
import { restoreTestEnv } from "./support/env.ts";
import { selfLine } from "./support/self.ts";
import { testTmp } from "./support/tmp.ts";
import { T0, at, firedOf, lastToolResult, turnsOf, withCharacter, withTriggers } from "./support/wakes.ts";

afterAll(restoreTestEnv);
afterEach(() => setSystemTime());

const named = (app: AppConfig): void => {
  withTriggers(app);
  app.chat.display_name = "User";
};

const fileOf = (settings: readonly string[], text = ""): string => ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");

async function put(folder: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), content);
}

async function git(folder: string, ...args: string[]): Promise<void> {
  const child = Bun.spawn(["git", "-c", "init.defaultBranch=main", ...args], { cwd: folder, stdout: "ignore", stderr: "ignore" });
  expect(await child.exited).toBe(0);
}

// A chore that adds a line to a log each time it runs, so a test can count its runs apart from what Shore says.
const chore = (log: string): string => fileOf(["every: 10m", "wake: false", `check: echo ran >> ${log}; echo ran`]);

const runs = async (path: string): Promise<number> => (await readFile(path, "utf8").catch(() => "")).split("\n").filter((line) => line !== "").length;

// What `shore self schedules` prints, without its heading.
async function listed(runtime: ShoreRuntime): Promise<string[]> {
  const all = await handleListTriggers(Texts.of(runtime.registry.effectiveConfig("ada")), runtime.triggers.view("ada"), "User");
  return all.split("\n\n").slice(1);
}

async function stands(runtime: ShoreRuntime, name: string): Promise<string> {
  return (await listed(runtime)).find((each) => each.startsWith(`${name} (`))?.split("\n  ")[1] ?? "";
}

// The user's newest message as the reply was shown it: the lines Shore put above it, then the text.
const shown = (request: SidecarRequest | undefined): string[] => (turnsOf(request).at(-1)?.[1] ?? "").split("|");

// The record, oldest entry first.
async function recorded(runtime: ShoreRuntime): Promise<string[]> {
  return (await runtime.triggers.record("ada").entries()).map((each) => [each.what, ...each.during.map((during) => `during ${during}`), ...(each.found === undefined ? [] : [`found ${each.found}`])].join(" | ")).reverse();
}

async function ticks(runtime: ShoreRuntime, minutes: number): Promise<void> {
  at(minutes);
  await runtime.triggers.tick();
}

for (const repository of [false, true]) {
  test(`a schedule whose file Shore can't read stands as it was last read and waits: its count stays, she is told once, and it runs what came due once the file can be read again${repository ? ", in a repository too" : ""}`, async () => {
    await withCharacter(async ({ runtime, script, workspace, say }) => {
      if (repository) await git(workspace, "init", "--quiet");
      await put(workspace, "Mail-Check.md", chore("mail.log"));
      await put(workspace, "lamp.md", chore("lamp.log"));
      await say("hello");
      await ticks(runtime, 1);
      await ticks(runtime, 11);
      expect([await firedOf(runtime, "Mail-Check"), await firedOf(runtime, "lamp")]).toEqual([1, 1]);

      await chmod(join(workspace, "Mail-Check.md"), 0o000);
      try {
        await ticks(runtime, 12);
        expect(await stands(runtime, "Mail-Check")).toBe("waiting: Shore can't read its file (permission denied)");
        // Its time comes and it doesn't run. The schedule beside it does.
        await ticks(runtime, 21);
        expect([await firedOf(runtime, "Mail-Check"), await firedOf(runtime, "lamp")]).toEqual([1, 2]);
        expect([await runs(join(workspace, "mail.log")), await runs(join(workspace, "lamp.log"))]).toEqual([1, 2]);
        await say("anything?");
        expect(shown(script.replies[1])).toEqual([
          '[Shore can\'t read Mail-Check.md: permission denied. Your schedule "Mail-Check" stands as it was last read and waits until Shore can read it.]',
          "anything?",
        ]);
        await say("and now?");
        expect(shown(script.replies[2])).toEqual(["and now?"]);
      } finally {
        await chmod(join(workspace, "Mail-Check.md"), 0o644);
      }

      // Readable again: the time that came due while it waited runs once, the count goes on, and nothing calls it new.
      await ticks(runtime, 23);
      expect(await firedOf(runtime, "Mail-Check")).toBe(2);
      expect(await runs(join(workspace, "mail.log"))).toBe(2);
      expect(await stands(runtime, "Mail-Check")).toStartWith("next run ");
      await say("back?");
      expect(shown(script.replies[3])).toEqual(["back?"]);
      // The record of changes has the two files once: no entry says one was removed or added again.
      expect((await recorded(runtime)).filter((each) => each.includes("Mail-Check.md") || each.includes("schedule files"))).toHaveLength(1);
    }, named);
  });
}

test("a folder of yours that Shore can't look in keeps the schedules last read there waiting, and every other schedule runs", async () => {
  const outside = await mkdtemp(testTmp("shore-cant-read-"));
  await put(outside, "boat/README.md", chore("boat.log"));
  const configure = (app: AppConfig): void => {
    named(app);
    app.triggers.folders = [outside];
  };
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "mail.md", chore("mail.log"));
    await say("hello");
    await ticks(runtime, 1);
    await ticks(runtime, 11);
    expect([await firedOf(runtime, "boat"), await firedOf(runtime, "mail")]).toEqual([1, 1]);

    await chmod(outside, 0o000);
    try {
      await ticks(runtime, 21);
      expect([await firedOf(runtime, "boat"), await firedOf(runtime, "mail")]).toEqual([1, 2]);
      expect(await stands(runtime, "boat")).toBe(`waiting: Shore can't look in ${outside} (permission denied)`);
      expect((await listed(runtime)).at(-1)).toBe(`Not running:\n- Shore can't look in ${outside}: permission denied.`);
      await say("anything?");
      expect(shown(script.replies[1])).toEqual([
        `[Shore can't look in ${outside}: permission denied. Your schedule "boat", last read there, stands as it was and waits until Shore can look.]`,
        "anything?",
      ]);
      await say("and now?");
      expect(shown(script.replies[2])).toEqual(["and now?"]);
    } finally {
      await chmod(outside, 0o755);
    }
    await ticks(runtime, 22);
    expect(await firedOf(runtime, "boat")).toBe(2);
    expect(await runs(join(outside, "boat", "boat.log"))).toBe(2);
    await say("back?");
    expect(shown(script.replies[3])).toEqual(["back?"]);
  }, configure);
});

test("a folder of yours that is gone keeps its schedules waiting until it is back, and taking it off your list ends them", async () => {
  const parent = await mkdtemp(testTmp("shore-cant-read-"));
  const outside = join(parent, "shared");
  await put(outside, "boat.md", chore("boat.log"));
  await put(outside, "nets.md", chore("nets.log"));
  const configure = (app: AppConfig): void => {
    named(app);
    app.triggers.folders = [outside];
  };
  await withCharacter(async ({ runtime, script, say }) => {
    await say("hello");
    await ticks(runtime, 1);
    await ticks(runtime, 11);
    expect([await firedOf(runtime, "boat"), await firedOf(runtime, "nets")]).toEqual([1, 1]);

    await rename(outside, join(parent, "away"));
    await ticks(runtime, 21);
    expect(await stands(runtime, "boat")).toBe(`waiting: Shore can't look in ${outside} (there is no such folder)`);
    await say("anything?");
    expect(shown(script.replies[1])).toEqual([
      `[Shore can't look in ${outside}: there is no such folder. Your schedules "boat" and "nets", last read there, stand as they were and wait until Shore can look.]`,
      "anything?",
    ]);
    await rename(join(parent, "away"), outside);
    await ticks(runtime, 22);
    expect([await firedOf(runtime, "boat"), await firedOf(runtime, "nets")]).toEqual([2, 2]);

    // Off your list, the folder is no longer looked in, and what was read there is over.
    await rename(outside, join(parent, "away"));
    runtime.config.app.triggers.folders = [];
    await ticks(runtime, 23);
    expect(await listed(runtime)).toEqual([]);
  }, configure);
});

test("a folder inside her workspace that Shore can't enter stops no schedule beside it, and one last read inside it waits", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "mail.md", chore("mail.log"));
    await put(workspace, "locked/nets.md", chore("../nets.log"));
    await say("hello");
    await ticks(runtime, 1);
    await ticks(runtime, 11);
    expect([await firedOf(runtime, "mail"), await firedOf(runtime, "nets")]).toEqual([1, 1]);

    await chmod(join(workspace, "locked"), 0o000);
    try {
      await ticks(runtime, 21);
      expect([await firedOf(runtime, "mail"), await firedOf(runtime, "nets")]).toEqual([2, 1]);
      expect(await stands(runtime, "nets")).toBe("waiting: Shore can't read its file (permission denied)");
    } finally {
      await chmod(join(workspace, "locked"), 0o755);
    }
    await ticks(runtime, 22);
    expect(await firedOf(runtime, "nets")).toBe(2);
  }, named);
});

test("a file that is deleted, that git now ignores or whose folder became a repository of its own is gone, not kept", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await git(workspace, "init", "--quiet");
    await put(workspace, "mail.md", chore("mail.log"));
    await put(workspace, "drafts/nets.md", chore("nets.log"));
    await put(workspace, "boat/README.md", chore("boat.log"));
    await say("hello");
    await ticks(runtime, 1);
    await ticks(runtime, 11);
    expect([await firedOf(runtime, "mail"), await firedOf(runtime, "nets"), await firedOf(runtime, "boat")]).toEqual([1, 1, 1]);

    await rm(join(workspace, "mail.md"));
    await put(workspace, ".gitignore", "drafts/\n");
    await git(join(workspace, "boat"), "init", "--quiet");
    await ticks(runtime, 21);
    expect(await listed(runtime)).toEqual([]);
    // Back again they are new: nothing of the old count is left.
    await put(workspace, "mail.md", chore("mail.log"));
    await ticks(runtime, 22);
    expect(await firedOf(runtime, "mail")).toBe(0);
  }, named);
});

test("a copy can't take the name of a schedule whose file Shore can't read, and a file with a mistake keeps its name too", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "mail.md", chore("mail.log"));
    await put(workspace, "wrong.md", fileOf(["every: soon"], "Text."));
    await say("hello");
    await ticks(runtime, 1);
    await chmod(join(workspace, "mail.md"), 0o000);
    await chmod(join(workspace, "wrong.md"), 0o000);
    try {
      await put(workspace, "a/mail.md", chore("copy.log"));
      await put(workspace, "a/wrong.md", chore("copy.log"));
      await ticks(runtime, 11);
      expect((await listed(runtime)).at(-1)).toBe([
        "Not running:",
        "- a/mail.md: `mail` is already the name of `mail.md`, which keeps it. Give this one another `name`.",
        "- a/wrong.md: `wrong` is already the name of `wrong.md`, which keeps it. Give this one another `name`.",
        "- wrong.md: Shore can't read it (permission denied).",
      ].join("\n"));
      expect(await runs(join(workspace, "a", "copy.log"))).toBe(0);
    } finally {
      await chmod(join(workspace, "mail.md"), 0o644);
      await chmod(join(workspace, "wrong.md"), 0o644);
    }
  }, named);
});

test("after Shore restarts, a schedule whose file it can't read still stands as it was last read, under the name as it was written", async () => {
  const root = await mkdtemp(testTmp("shore-cant-read-"));
  let file = "";
  // A character that is kept from one start to the next starts at whatever time it is, so the first start sets the time itself.
  at(0);
  await withCharacter(async ({ runtime, workspace, say }) => {
    file = join(workspace, "Mail-Check.md");
    await put(workspace, "Mail-Check.md", chore("mail.log"));
    await say("hello");
    await ticks(runtime, 1);
    await ticks(runtime, 11);
    expect(await firedOf(runtime, "Mail-Check")).toBe(1);
  }, named, root);
  await chmod(file, 0o000);
  try {
    await withCharacter(async ({ runtime, script, say }) => {
      at(12);
      await say("are you there?");
      expect(shown(script.replies[0])).toEqual([
        '[Shore can\'t read Mail-Check.md: permission denied. Your schedule "Mail-Check" stands as it was last read and waits until Shore can read it.]',
        "are you there?",
      ]);
      await ticks(runtime, 21);
      expect(await listed(runtime)).toEqual([
        "Mail-Check (Mail-Check.md): every 10m, runs `echo ran >> mail.log; echo ran`, never wakes you\n  waiting: Shore can't read its file (permission denied)",
      ]);
      expect(await firedOf(runtime, "Mail-Check")).toBe(1);
    }, named, root);
  } finally {
    await chmod(file, 0o644);
  }
});

test("a file that changed while Shore couldn't read it is entered in the record as found, since nothing says what was running when it changed", async () => {
  await withCharacter(async ({ runtime, workspace, say }) => {
    await put(workspace, "mail.md", chore("mail.log"));
    await say("hello");
    const before = (await recorded(runtime)).length;
    await chmod(join(workspace, "mail.md"), 0o000);
    await ticks(runtime, 1);
    await chmod(join(workspace, "mail.md"), 0o644);
    await put(workspace, "mail.md", chore("other.log"));
    await say("changed?");
    expect((await recorded(runtime)).slice(before)).toEqual(["changed mail.md | found after Shore could not read some of the schedule files"]);
  }, named);
});

type Content = { data: string } | { error: { code?: string; message: string } };
type Ran = { code: number; stdout: string; stderr: string };

const never = async (signal?: AbortSignal): Promise<never> => await new Promise((_resolve, reject) => {
  if (signal?.aborted === true) {
    reject(signal.reason as Error);
    return;
  }
  signal?.addEventListener("abort", () => { reject(signal.reason as Error); });
  // Left alone for a second it gives up, so that a look without a limit fails its test and doesn't hang it.
  setTimeout(() => { reject(new Error("never stopped")); }, 1_000).unref();
});

// A stand-in for her workspace at /ws/ada. `files` are the files there are, with their text or with why they can't be read.
// `hung` is a folder that never answers, `git` what git says in a folder that is a repository, `walk` what the walk exits with
// and leaves out in a folder, `silent` the files a read is asked for and gives no answer about, and `stuck` the ones a read never comes back from.
function standIn(parts: { files: Record<string, string | Content>; hung?: string; git?: Record<string, Ran>; walk?: Record<string, { code: number; leavesOut?: string[] }>; silent?: string[]; stuck?: string[] }): { workspace: CharacterWorkspace; looked: string[] } {
  const looked: string[] = [];
  const workspace = {
    dir: "/ws/ada",
    call: async (op: string, args: { path?: string; paths?: string[] }, signal?: AbortSignal) => {
      if (op === "entries") {
        looked.push(args.path ?? "");
        return args.path === parts.hung ? await never(signal) : [];
      }
      if ((args.paths ?? []).some((path) => parts.stuck?.includes(path) === true)) return await never(signal);
      if ((args.paths ?? []).some((path) => parts.silent?.includes(path) === true)) return [];
      return (args.paths ?? []).map((path): Content => {
        const file = parts.files[path];
        if (file === undefined) return { error: { code: "ENOENT", message: `ENOENT: no such file or directory, open '${path}'` } };
        return typeof file === "string" ? { data: Buffer.from(file).toString("base64") } : file;
      });
    },
    run: async (program: string, args: readonly string[], options: { cwd?: string } = {}): Promise<Ran> => {
      if (program === "git") {
        const folder = args[args.indexOf("-C") + 1] ?? "";
        const said = parts.git?.[folder];
        if (said === undefined) return await Promise.resolve({ code: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git" });
        return args.includes("rev-parse") ? { code: 0, stdout: "true\n", stderr: "" } : said;
      }
      const folder = options.cwd ?? "";
      const walk = parts.walk?.[folder];
      const reached = Object.keys(parts.files).filter((path) => path.startsWith(`${folder}/`) && walk?.leavesOut?.includes(path) !== true);
      return { code: walk?.code ?? 0, stdout: reached.map((path) => `./${path.slice(folder.length + 1)}\0`).join(""), stderr: "" };
    },
  } as unknown as CharacterWorkspace;
  return { workspace, looked };
}

const BOAT: Schedule = { name: "boat", file: "/mnt/slow/boat.md", folder: "/mnt/slow", when: { kind: "every", everyMs: 600_000 }, wakes: false, text: "", check: "echo ran", thread: undefined, limitMs: undefined, cooldownMs: undefined, between: undefined };
const MAIL: Schedule = { ...BOAT, name: "mail", file: "mail.md", folder: "." };
const KNOWS_MAIL: Known = { holders: { mail: "mail.md" }, last: { mail: MAIL } };

test("a folder that never answers is given up at the limit and keeps its schedules waiting, while the other folders are read all the same", async () => {
  const { workspace } = standIn({ hung: "/mnt/slow", files: { "/ws/ada/mail.md": chore("mail.log") } });
  const found = await scan(workspace, [".", "/mnt/slow"], { holders: { boat: "/mnt/slow/boat.md" }, last: { boat: BOAT } }, 50);
  expect(found.schedules.map((each) => each.name)).toEqual(["boat", "mail"]);
  expect(found.unread).toEqual([{ name: "boat", file: "/mnt/slow/boat.md", why: "it took longer than 0.05 seconds", folder: "/mnt/slow" }]);
  expect(found.folders).toEqual([{ folder: "/mnt/slow", why: "it took longer than 0.05 seconds", slow: true }]);
});

test("a folder that ran out of time is not looked in again by a message or by the end of a reply, only by the clock and the list", async () => {
  const { workspace, looked } = standIn({ hung: "/mnt/slow", files: {} });
  const first = await scan(workspace, [".", "/mnt/slow"], { holders: {}, last: {} }, 50);
  expect(looked).toEqual(["/ws/ada", "/mnt/slow"]);
  // What a message's look is given: the folders that ran out of time, each with why.
  const skip = new Map(first.folders.filter((each) => each.slow).map((each) => [each.folder, each.why]));
  const second = await scan(workspace, [".", "/mnt/slow"], { holders: {}, last: {}, skip }, 50);
  expect(looked).toEqual(["/ws/ada", "/mnt/slow", "/ws/ada"]);
  expect(second.folders).toEqual(first.folders);
});

test("a repository git can't list is not walked instead: its schedules wait, since nothing else says which files it ignores", async () => {
  const { workspace } = standIn({ files: { "/ws/ada/mail.md": chore("mail.log"), "/ws/ada/drafts/ignored.md": chore("draft.log") }, git: { "/ws/ada": { code: 128, stdout: "", stderr: "warning: something else\nfatal: index file corrupt\n" } } });
  const found = await scan(workspace, ["."], KNOWS_MAIL);
  expect(found.folders).toEqual([{ folder: "", why: "git couldn't list its files: fatal: index file corrupt", slow: false }]);
  expect(found.schedules).toEqual([MAIL]);
  expect(found.unread).toEqual([{ name: "mail", file: "mail.md", why: "git couldn't list its files: fatal: index file corrupt", folder: "" }]);
  expect(found.files).toEqual([]);
});

test("a walk that couldn't reach everything proves nothing by leaving a file out: one that can still be read is a schedule as before, and one that is gone is gone", async () => {
  const partly = { "/ws/ada": { code: 1, leavesOut: ["/ws/ada/mail.md"] } };
  const there = await scan(standIn({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: partly }).workspace, ["."], KNOWS_MAIL);
  expect([there.schedules.map((each) => each.name), there.unread, there.files.map((each) => each.file)]).toEqual([["mail"], [], ["mail.md"]]);
  const gone = await scan(standIn({ files: {}, walk: partly }).workspace, ["."], KNOWS_MAIL);
  expect([gone.schedules, gone.unread]).toEqual([[], []]);
  // A walk that reached everything and left it out is believed: it is in a repository of its own now, or no markdown file any more.
  const leftOut = await scan(standIn({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: { "/ws/ada": { code: 0, leavesOut: ["/ws/ada/mail.md"] } } }).workspace, ["."], KNOWS_MAIL);
  expect([leftOut.schedules, leftOut.unread]).toEqual([[], []]);
});

test("why a file can't be read is said in the system's own few words, and a read that gives no answer or runs out of time keeps the schedule too", async () => {
  const why = async (parts: Parameters<typeof standIn>[0], limitMs?: number): Promise<string | undefined> => (await scan(standIn(parts).workspace, ["."], KNOWS_MAIL, limitMs)).unread[0]?.why;
  expect(await why({ files: { "/ws/ada/mail.md": { error: { code: "EIO", message: "EIO: i/o error, read" } } } })).toBe("i/o error");
  expect(await why({ files: { "/ws/ada/mail.md": { error: { message: "EPERM: operation not permitted, open '/ws/ada/mail.md'" } } } })).toBe("permission denied");
  expect(await why({ files: { "/ws/ada/mail.md": { error: { code: "EACCES", message: "the helper was refused" } } } })).toBe("permission denied");
  expect(await why({ files: { "/ws/ada/mail.md": { error: { message: "the workspace is busy\nand more that nobody needs" } } } })).toBe("the workspace is busy");
  expect(await why({ files: { "/ws/ada/mail.md": chore("mail.log") }, silent: ["/ws/ada/mail.md"] })).toBe("it couldn't be read");
  // Left out by the walk and asked after by name: an answer that can't be read, none at all, and one that never comes.
  const leftOut = { "/ws/ada": { code: 0, leavesOut: ["/ws/ada/mail.md"] } };
  expect(await why({ files: { "/ws/ada/mail.md": { error: { code: "EACCES", message: "EACCES: permission denied, open" } } }, walk: leftOut })).toBe("permission denied");
  expect(await why({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: leftOut, silent: ["/ws/ada/mail.md"] })).toBe("it couldn't be read");
  expect(await why({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: leftOut, stuck: ["/ws/ada/mail.md"] }, 50)).toBe("it took longer than 0.05 seconds");
});

test("a folder on your list that lies inside her workspace gives each of its schedules once", async () => {
  const { workspace, looked } = standIn({ files: { "/ws/ada/notes/mail.md": chore("mail.log") } });
  const found = await scan(workspace, [".", "notes", "/ws/ada/notes"], { holders: {}, last: {} });
  expect([found.schedules.map((each) => each.file), found.problems, found.looked]).toEqual([["notes/mail.md"], [], 1]);
  // Named twice, it is looked in once.
  expect(looked).toEqual(["/ws/ada", "/ws/ada/notes"]);
});

// The clock that looks at her files, with a look that a test answers itself.
async function clockWith(look: (known: Known) => Promise<Scan>): Promise<CharacterTriggers> {
  return new CharacterTriggers({
    characterDir: await mkdtemp(testTmp("shore-cant-read-")), timeZone: "UTC", now: () => T0,
    settings: () => ({ enabled: true, checks: true, wakeCooldownMs: 0, checkLimitMs: 1_000, maxWakeLimitMs: 60_000, off: [] }),
    dormant: () => false, statuses: () => [], scan: look,
    runCheck: async () => await Promise.resolve({ kind: "quiet" }), wake: () => {},
  });
}

const WORDS = { user: "User", clock: (instant: number): string => new Date(instant).toISOString(), length: (ms: number): string => `${String(ms)} ms` };

test("a folder that ran out of time is left to the clock and the list: a message and the end of a reply don't look in it again, and she is told once what waits there", async () => {
  const left: (string[] | undefined)[] = [];
  let slow = false;
  const why = "it took longer than 10 seconds";
  const clock = await clockWith(async (known) => {
    left.push(known.skip === undefined ? undefined : [...known.skip.keys()]);
    return await Promise.resolve({
      schedules: [BOAT], problems: [], holders: { boat: BOAT.file }, looked: slow ? 0 : 1, files: [],
      folders: slow ? [{ folder: "/mnt/slow", why, slow: true }] : [],
      unread: slow ? [{ name: "boat", file: BOAT.file, why, folder: "/mnt/slow" }] : [],
    });
  });
  await clock.tick();
  expect(await clock.news(WORDS)).toHaveLength(1);
  left.length = 0;

  // The clock looks everywhere. The end of a reply and a message leave the folder out, and the list looks everywhere again.
  slow = true;
  await clock.tick();
  await clock.look();
  const told = await clock.news(WORDS);
  expect(await clock.news(WORDS)).toEqual([]);
  await clock.view();
  await clock.look();
  expect(left).toEqual([undefined, ["/mnt/slow"], ["/mnt/slow"], ["/mnt/slow"], undefined, ["/mnt/slow"]]);
  expect(told).toEqual([`[Shore can't look in /mnt/slow: ${why}. Your schedule "boat", last read there, stands as it was and waits until Shore can look.]`]);

  // Once the clock has read it, every look goes there again, and nothing more is said.
  slow = false;
  await clock.tick();
  await clock.look();
  expect(left.slice(6)).toEqual([undefined, undefined]);
  expect(await clock.news(WORDS)).toEqual([]);
});

test("a look that fails outright changes nothing: no schedule is dropped, nothing runs and nothing is said until a look works", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    let fails = false;
    const clock = await clockWith(async () => {
      if (fails) throw new Error("no workspace");
      return await Promise.resolve({ schedules: [BOAT], problems: [], holders: { boat: BOAT.file }, looked: 1, files: [], folders: [], unread: [] });
    });
    await clock.tick();
    expect(await clock.news(WORDS)).toHaveLength(1);
    fails = true;
    await clock.tick();
    expect(await clock.news(WORDS)).toEqual([]);
    const view = await clock.view();
    expect([view.listed, view.triggers.map((each) => each.trigger.name)]).toEqual([undefined, ["boat"]]);
    expect(warned.mock.calls.filter(([line]) => String(line).includes("could not look for schedules")).length).toBe(3);
    fails = false;
    expect((await clock.view()).listed?.listing.schedules.map(({ schedule }) => schedule.name)).toEqual(["boat"]);
  } finally {
    warned.mockRestore();
  }
});

test("a file that goes between the listing and the read is gone and not kept, whether the system says so with its code or only in its words", async () => {
  const gone = [
    { code: "ENOENT", message: "no such file" },
    { message: "ENOENT: no such file or directory, open '/ws/ada/mail.md'" },
    { code: "ENOTDIR", message: "not a directory" },
    { message: "ENOTDIR: not a directory, open '/ws/ada/mail.md'" },
  ];
  for (const error of gone) {
    const found = await scan(standIn({ files: { "/ws/ada/mail.md": { error } } }).workspace, ["."], KNOWS_MAIL);
    expect([error, found.schedules, found.unread]).toEqual([error, [], []]);
  }
});

test("her workspace is called her workspace when Shore can't look in it: in a schedule's status, in the list and in what she is told", async () => {
  const why = "git couldn't list its files: fatal: index file corrupt";
  let shut = false;
  const clock = await clockWith(async () => await Promise.resolve({
    schedules: [MAIL], problems: [], holders: { mail: MAIL.file }, looked: shut ? 0 : 1, files: [],
    folders: shut ? [{ folder: "", why, slow: false }] : [],
    unread: shut ? [{ name: "mail", file: MAIL.file, why, folder: "" }] : [],
  }));
  await clock.tick();
  await clock.news(WORDS);
  shut = true;
  await clock.tick();
  const shownNow = (await clock.view()).listed;
  expect(shownNow === undefined ? [] : list(shownNow.listing, shownNow.around, WORDS).split("\n\n").slice(1)).toEqual([
    `mail (mail.md): every 10m, runs \`echo ran\`, never wakes you\n  waiting: Shore can't look in your workspace (${why})`,
    `Not running:\n- Shore can't look in your workspace: ${why}.`,
  ]);
  expect(await clock.news(WORDS)).toEqual([`[Shore can't look in your workspace: ${why}. Your schedule "mail", last read there, stands as it was and waits until Shore can look.]`]);
});

test("a folder Shore can't look in for any reason but time is looked in again by every look, so a message finds it as soon as it is back", async () => {
  const left: (string[] | undefined)[] = [];
  const clock = await clockWith(async (known) => {
    left.push(known.skip === undefined ? undefined : [...known.skip.keys()]);
    return await Promise.resolve({
      schedules: [BOAT], problems: [], holders: { boat: BOAT.file }, looked: 0, files: [],
      folders: [{ folder: "/mnt/slow", why: "permission denied", slow: false }],
      unread: [{ name: "boat", file: BOAT.file, why: "permission denied", folder: "/mnt/slow" }],
    });
  });
  await clock.tick();
  await clock.look();
  await clock.news(WORDS);
  expect(left).toEqual([undefined, undefined, undefined]);
});

test("more schedules in a folder Shore can't look in than can be named in a line are counted, and up to five are named", async () => {
  const told = async (count: number): Promise<string[]> => {
    const all = Array.from({ length: count }, (_each, index): Schedule => ({ ...BOAT, name: `boat-${String(index + 1)}`, file: `/mnt/slow/boat-${String(index + 1)}.md` }));
    let shut = false;
    const clock = await clockWith(async () => await Promise.resolve({
      schedules: all, problems: [], holders: Object.fromEntries(all.map((each) => [each.name, each.file])), looked: shut ? 0 : count, files: [],
      folders: shut ? [{ folder: "/mnt/slow", why: "permission denied", slow: false }] : [],
      unread: shut ? all.map((each) => ({ name: each.name, file: each.file, why: "permission denied", folder: "/mnt/slow" })) : [],
    }));
    await clock.tick();
    await clock.news(WORDS);
    shut = true;
    await clock.tick();
    return await clock.news(WORDS);
  };
  expect(await told(5)).toEqual(['[Shore can\'t look in /mnt/slow: permission denied. Your schedules "boat-1", "boat-2", "boat-3", "boat-4" and "boat-5", last read there, stand as they were and wait until Shore can look.]']);
  expect(await told(6)).toEqual(["[Shore can't look in /mnt/slow: permission denied. Your 6 schedules last read there stand as they were and wait until Shore can look.]"]);
});

test("a new schedule that Shore can't read by the time she is told of it gets one line, which says that it waits, and no second line later", async () => {
  let unread = false;
  const clock = await clockWith(async () => await Promise.resolve({
    schedules: [MAIL], problems: [], holders: { mail: MAIL.file }, looked: unread ? 0 : 1, files: [], folders: [],
    unread: unread ? [{ name: "mail", file: MAIL.file, why: "permission denied" }] : [],
  }));
  await clock.tick();
  unread = true;
  await clock.tick();
  expect(await clock.news(WORDS)).toEqual(['[Shore read your new schedule "mail" from mail.md: every 10m, runs `echo ran`, never wakes you. It is waiting: Shore can\'t read its file (permission denied).]']);
  expect(await clock.news(WORDS)).toEqual([]);
});

test("a pause lifted while Shore can't read the schedule's file is told as resumed once, and not again at every message", async () => {
  let unread = false;
  const clock = await clockWith(async () => await Promise.resolve({
    schedules: [MAIL], problems: [], holders: { mail: MAIL.file }, looked: unread ? 0 : 1, files: [], folders: [],
    unread: unread ? [{ name: "mail", file: MAIL.file, why: "permission denied" }] : [],
  }));
  await clock.tick();
  await clock.news(WORDS);
  await clock.pause("mail");
  expect(await clock.news(WORDS)).toEqual(['[User paused your schedule "mail".]']);
  unread = true;
  await clock.tick();
  expect(await clock.news(WORDS)).toEqual(['[Shore can\'t read mail.md: permission denied. Your schedule "mail" stands as it was last read and waits until Shore can read it.]']);
  await clock.resume("mail");
  expect(await clock.news(WORDS)).toEqual(['[User resumed your schedule "mail".]']);
  expect(await clock.news(WORDS)).toEqual([]);
});

const wake = (...words: string[]): { name: "bash"; input: { command: string } } => ({ name: "bash", input: { command: selfLine("wake", ...words) } });

test("a schedule Shore can't read is not run by hand either: `--run` is refused in the words of its status, and a wake of it asked for just before fails for that reason, not as a schedule she no longer has", async () => {
  await withCharacter(async ({ runtime, script, workspace, say, thread }) => {
    await put(workspace, "mail.md", fileOf(["at: 08:00", "check: echo ran >> mail.log"], "Read the mail."));
    await say("hello");
    script.replyTool = wake("--run", "mail");
    await say("run it once");
    expect(lastToolResult(await thread("main"))?.failed).toBe(false);

    await chmod(join(workspace, "mail.md"), 0o000);
    try {
      await runtime.autonomy.runDue();
      expect([script.wakes.length, await runs(join(workspace, "mail.log")), runtime.autonomy.askedWakes("ada").length]).toEqual([0, 0, 0]);
      await say("did it run?");
      expect(shown(script.replies.at(-1))).toEqual([
        [
          '[Shore can\'t read mail.md: permission denied. Your schedule "mail" stands as it was last read and waits until Shore can read it.]',
          '[Wake 1, which you asked for, failed at Friday 2026-10-30 · 12:00 PM: Shore can\'t read its file (permission denied). It isn\'t tried again. It was: your schedule "mail", once]',
        ].join("\n"),
        "did it run?",
      ]);
      script.replyTool = wake("--run", "mail");
      await say("try again");
      expect(lastToolResult(await thread("main"))).toEqual({ text: 'io: your schedule "mail" can\'t be run while it is waiting: Shore can\'t read its file (permission denied)', failed: true });
      expect(runtime.autonomy.askedWakes("ada")).toEqual([]);
    } finally {
      await chmod(join(workspace, "mail.md"), 0o644);
    }
  }, named);
});

test("a schedule whose check was failing before Shore couldn't read its file is not told as failing anew once the file can be read again", async () => {
  await withCharacter(async ({ runtime, script, workspace, say }) => {
    await put(workspace, "mail.md", fileOf(["every: 10m", "wake: false", "check: echo no >&2; exit 2"]));
    await say("hello");
    await ticks(runtime, 1);
    await ticks(runtime, 11);
    await say("anything?");
    expect(shown(script.replies.at(-1))).toEqual(['[Your schedule "mail" stopped running at Friday 2026-10-30 · 12:11 PM: its check exited with status 2: no.]', "anything?"]);
    await chmod(join(workspace, "mail.md"), 0o000);
    try {
      await ticks(runtime, 12);
      await say("and now?");
      expect(shown(script.replies.at(-1))).toEqual(['[Shore can\'t read mail.md: permission denied. Your schedule "mail" stands as it was last read and waits until Shore can read it.]', "and now?"]);
    } finally {
      await chmod(join(workspace, "mail.md"), 0o644);
    }
    await ticks(runtime, 21);
    expect(await stands(runtime, "mail")).toStartWith("not running since ");
    await say("back?");
    expect(shown(script.replies.at(-1))).toEqual(["back?"]);
  }, named);
});

test("a file that is new in a folder Shore couldn't look in at the look before is entered in the record as found, and one that is new while Shore could look everywhere is not", async () => {
  const outside = await mkdtemp(testTmp("shore-cant-read-"));
  await put(outside, "boat.md", chore("boat.log"));
  const configure = (app: AppConfig): void => {
    named(app);
    app.triggers.folders = [outside];
  };
  await withCharacter(async ({ runtime, say }) => {
    await say("hello");
    const before = (await recorded(runtime)).length;
    await chmod(outside, 0o000);
    try {
      await ticks(runtime, 1);
    } finally {
      await chmod(outside, 0o755);
    }
    await put(outside, "nets.md", chore("nets.log"));
    await say("anything new?");
    expect((await recorded(runtime)).slice(before)).toEqual([`added ${join("/", outside, "nets.md")} | found after Shore could not read some of the schedule files`]);
    await put(outside, "oars.md", chore("oars.log"));
    await say("and now?");
    expect((await recorded(runtime)).slice(before + 1)).toEqual([`added ${join("/", outside, "oars.md")}`]);
  }, configure);
});
