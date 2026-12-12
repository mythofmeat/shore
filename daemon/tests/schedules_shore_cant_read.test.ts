import { afterAll, afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Schedule } from "../src/autonomy/schedule_file.ts";
import { keptPauses, markOf, paused, renamed, scan, whyNot, within, type Known, type Scan } from "../src/autonomy/schedule_scan.ts";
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

const chore = (log: string): string => fileOf(["every: 10m", "wake: false", `check: echo ran >> ${log}; echo ran`]);

const runs = async (path: string): Promise<number> => (await readFile(path, "utf8").catch(() => "")).split("\n").filter((line) => line !== "").length;

async function listed(runtime: ShoreRuntime): Promise<string[]> {
  const all = await handleListTriggers(Texts.of(runtime.registry.effectiveConfig("ada")), runtime.triggers.view("ada"), "User");
  return all.split("\n\n").slice(1);
}

async function stands(runtime: ShoreRuntime, name: string): Promise<string> {
  return (await listed(runtime)).find((each) => each.startsWith(`${name} (`))?.split("\n  ")[1] ?? "";
}

const shown = (request: SidecarRequest | undefined): string[] => (turnsOf(request).at(-1)?.[1] ?? "").split("|");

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

      await ticks(runtime, 23);
      expect(await firedOf(runtime, "Mail-Check")).toBe(2);
      expect(await runs(join(workspace, "mail.log"))).toBe(2);
      expect(await stands(runtime, "Mail-Check")).toStartWith("next run ");
      await say("back?");
      expect(shown(script.replies[3])).toEqual(["back?"]);
    }, named);
  });
}

test("a folder of yours that Shore can't look in keeps the schedules last read there waiting, and every other schedule runs", async () => {
  const outside = await mkdtemp(testTmp("shore-cant-read-"));
  await put(outside, "boat/README.md", chore("boat.log"));
  const configure = (app: AppConfig): void => {
    named(app);
    app.wakes.folders = [outside];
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
    app.wakes.folders = [outside];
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

    await rename(outside, join(parent, "away"));
    runtime.config.app.wakes.folders = [];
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
    await put(workspace, "mail.md", chore("mail.log"));
    await ticks(runtime, 22);
    expect(await firedOf(runtime, "mail")).toBe(0);
  }, named);
});

test("a copy with the name of a schedule whose file Shore can't read stops them both, as does a copy of a file with a mistake", async () => {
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
        "- a/mail.md: `mail` is also the name of `mail.md`, so neither of them runs. Give each its own `name`.",
        "- mail.md: `mail` is also the name of `a/mail.md`, so neither of them runs. Give each its own `name`.",
        "- mail.md: Shore can't read it (permission denied).",
        "- a/wrong.md: `wrong` is also the name of `wrong.md`, so neither of them runs. Give each its own `name`.",
        "- wrong.md: `wrong` is also the name of `a/wrong.md`, so neither of them runs. Give each its own `name`.",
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

const never = async (signal?: AbortSignal): Promise<never> => await new Promise((_resolve, reject) => {
  if (signal?.aborted === true) {
    reject(signal.reason as Error);
    return;
  }
  signal?.addEventListener("abort", () => { reject(signal.reason as Error); });
  setTimeout(() => { reject(new Error("never stopped")); }, 1_000).unref();
});

type Content = { data: string } | { error: { code?: string; message: string } };
type Ran = { code: number; stdout: string; stderr: string };

function standIn(parts: { files: Record<string, string | Content>; hung?: string; git?: Record<string, Ran>; walk?: Record<string, { code: number; leavesOut?: string[] }>; silent?: string[]; stuck?: string[]; refuses?: unknown; gitHangs?: boolean }): { workspace: CharacterWorkspace; looked: string[]; reads: string[][] } {
  const looked: string[] = [];
  const reads: string[][] = [];
  const workspace = {
    dir: "/ws/ada",
    texts: new Texts(),
    call: async (op: string, args: { path?: string; paths?: string[] }, signal?: AbortSignal) => {
      if (op === "entries") {
        looked.push(args.path ?? "");
        return args.path === parts.hung ? await never(signal) : [];
      }
      reads.push(args.paths ?? []);
      if ("refuses" in parts) throw parts.refuses;
      if ((args.paths ?? []).some((path) => parts.stuck?.includes(path) === true)) return await never(signal);
      if ((args.paths ?? []).some((path) => parts.silent?.includes(path) === true)) return [];
      return (args.paths ?? []).map((path): Content => {
        const file = parts.files[path];
        if (file === undefined) return { error: { code: "ENOENT", message: `ENOENT: no such file or directory, open '${path}'` } };
        return typeof file === "string" ? { data: Buffer.from(file).toString("base64") } : file;
      });
    },
    run: async (program: string, args: readonly string[], options: { cwd?: string; signal?: AbortSignal } = {}): Promise<Ran> => {
      if (program === "git") {
        if (parts.gitHangs === true) await never(options.signal).catch(() => undefined);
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
  return { workspace, looked, reads };
}

const BOAT: Schedule = { name: "boat", file: "/mnt/slow/boat.md", folder: "/mnt/slow", when: { kind: "every", everyMs: 600_000 }, wakes: false, text: "", check: "echo ran", files: [], limitMs: undefined, cooldownMs: undefined, between: undefined };
const MAIL: Schedule = { ...BOAT, name: "mail", file: "mail.md", folder: "." };
const KNOWS_MAIL: Known = { holders: { mail: "mail.md" }, last: { mail: MAIL } };

test("a folder that never answers is given up at the limit and keeps its schedules waiting, while the other folders are read all the same", async () => {
  const { workspace } = standIn({ hung: "/mnt/slow", files: { "/ws/ada/mail.md": chore("mail.log") } });
  const found = await scan(workspace, [".", "/mnt/slow"], { holders: { boat: "/mnt/slow/boat.md" }, last: { boat: BOAT } }, 50);
  expect(found.schedules.map((each) => each.name)).toEqual(["boat", "mail"]);
  expect(found.unread).toEqual([{ name: "boat", file: "/mnt/slow/boat.md", why: "it took longer than 0.05 seconds", folder: "/mnt/slow" }]);
  expect(found.folders).toEqual([{ folder: "/mnt/slow", why: "it took longer than 0.05 seconds" }]);
});

test("a repository git can't list is not walked instead: its schedules wait, since nothing else says which files it ignores", async () => {
  const { workspace } = standIn({ files: { "/ws/ada/mail.md": chore("mail.log"), "/ws/ada/drafts/ignored.md": chore("draft.log") }, git: { "/ws/ada": { code: 128, stdout: "", stderr: "warning: something else\nfatal: index file corrupt\n" } } });
  const found = await scan(workspace, ["."], KNOWS_MAIL);
  expect(found.folders).toEqual([{ folder: "", why: "git couldn't list its files: fatal: index file corrupt" }]);
  expect(found.schedules).toEqual([MAIL]);
  expect(found.unread).toEqual([{ name: "mail", file: "mail.md", why: "git couldn't list its files: fatal: index file corrupt", folder: "" }]);
});

test("a walk that couldn't reach everything proves nothing by leaving a file out: one that can still be read is a schedule as before, and one that is gone is gone", async () => {
  const partly = { "/ws/ada": { code: 1, leavesOut: ["/ws/ada/mail.md"] } };
  const there = await scan(standIn({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: partly }).workspace, ["."], KNOWS_MAIL);
  expect([there.schedules.map((each) => each.name), there.unread]).toEqual([["mail"], []]);
  const gone = await scan(standIn({ files: {}, walk: partly }).workspace, ["."], KNOWS_MAIL);
  expect([gone.schedules, gone.unread]).toEqual([[], []]);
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
  const leftOut = { "/ws/ada": { code: 0, leavesOut: ["/ws/ada/mail.md"] } };
  expect(await why({ files: { "/ws/ada/mail.md": { error: { code: "EACCES", message: "EACCES: permission denied, open" } } }, walk: leftOut })).toBe("permission denied");
  expect(await why({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: leftOut, silent: ["/ws/ada/mail.md"] })).toBe("it couldn't be read");
  expect(await why({ files: { "/ws/ada/mail.md": chore("mail.log") }, walk: leftOut, stuck: ["/ws/ada/mail.md"] }, 50)).toBe("it took longer than 0.05 seconds");
});

test("a folder on your list that lies inside her workspace gives each of its schedules once", async () => {
  const { workspace, looked } = standIn({ files: { "/ws/ada/notes/mail.md": chore("mail.log") } });
  const found = await scan(workspace, [".", "notes", "/ws/ada/notes"], { holders: {}, last: {} });
  expect([found.schedules.map((each) => each.file), found.problems, found.looked]).toEqual([["notes/mail.md"], [], 1]);
  expect(looked).toEqual(["/ws/ada", "/ws/ada/notes"]);
});

test("a read that fails in its own words is told in them: a plain string thrown, or an abort that is not the time limit", async () => {
  const shut = async (refuses: unknown): Promise<string | undefined> => (await scan(standIn({ files: { "/ws/ada/mail.md": chore("mail.log") }, refuses }).workspace, ["."], KNOWS_MAIL)).folders[0]?.why;
  expect(await shut("the helper went away")).toBe("the helper went away");
  expect(await shut(new DOMException("The operation was aborted.", "AbortError"))).toBe("The operation was aborted.");
});

test("a folder whose repository check runs out of time is given up, not walked instead", async () => {
  const found = await scan(standIn({ files: { "/ws/ada/mail.md": chore("mail.log") }, gitHangs: true }).workspace, ["."], KNOWS_MAIL, 50);
  expect(found.folders).toEqual([{ folder: "", why: "it took longer than 0.05 seconds" }]);
});

test("a look asks the workspace only for files it has to read", async () => {
  const { workspace, reads } = standIn({ files: { "/ws/ada/notes/mail.md": chore("mail.log") } });
  await scan(workspace, [".", "notes"], { holders: {}, last: {} });
  expect(reads).toEqual([["/ws/ada/notes/mail.md"], ["/ws/ada/notes/mail.md"]]);
});

test("a schedule whose folder was taken off the list ends, even when a folder whose name starts the same can't be looked in", async () => {
  const slower: Schedule = { ...BOAT, file: "/mnt/slower/boat.md", folder: "/mnt/slower" };
  const found = await scan(standIn({ hung: "/mnt/slow", files: {} }).workspace, [".", "/mnt/slow"], { holders: { boat: slower.file }, last: { boat: slower } }, 50);
  expect([found.schedules, found.unread]).toEqual([[], []]);
});

test("a file that had a mistake, in a folder Shore can't look in now, says the folder it can't look in", async () => {
  const found = await scan(standIn({ hung: "/mnt/slow", files: {} }).workspace, [".", "/mnt/slow"], { holders: { boat: "/mnt/slow/boat.md" }, last: {} }, 50);
  expect(found.problems).toEqual([{ file: "/mnt/slow/boat.md", name: "boat", problem: "Shore can't look in /mnt/slow (it took longer than 0.05 seconds).", made: { of: "unread", why: "it took longer than 0.05 seconds", folder: "/mnt/slow" } }]);
});

test("the time limit on a look stops counting once the look is over", async () => {
  let kept: AbortSignal | undefined;
  expect(await within(20, async (signal) => { kept = signal; return await Promise.resolve("done"); })).toBe("done");
  await Bun.sleep(60);
  expect(kept?.aborted).toBe(false);
});

test("the time limit on a look never keeps Shore running on its own", async () => {
  const made: Timer[] = [];
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((handler: () => void, ms?: number) => {
    const timer = real(handler, ms);
    made.push(timer);
    return timer;
  }) as unknown as typeof setTimeout);
  let held: boolean[] = [];
  try {
    await within(1_000, async () => {
      held = made.map((timer) => timer.hasRef());
      return await Promise.resolve();
    });
  } finally {
    spy.mockRestore();
  }
  expect(held).toEqual([false]);
});

test("an error's code counts only when it is a word: one that merely reads as one is told by its message", () => {
  const texts = new Texts();
  const denied = texts.always("schedule_file_denied");
  expect([
    whyNot(texts, { code: ["EACCES"], message: "the disk said no" }),
    whyNot(texts, { code: "EACCES", message: "the disk said no" }),
  ]).toEqual(["the disk said no", denied]);
});

test("a pause holds the schedule of its name or its file, and follows the file when the name changes", () => {
  const lamp = { name: "lamp", file: "lamp.md" };
  expect([
    paused(lamp, [{ name: "mail", file: "mail.md" }], T0),
    paused(lamp, [{ name: "LAMP", file: "old.md" }], T0)?.name,
    paused(lamp, [{ name: "light", file: "lamp.md", until: T0 + 1 }], T0)?.name,
    paused(lamp, [{ name: "lamp", file: "lamp.md", until: T0 }], T0),
  ]).toEqual([undefined, "LAMP", "light", undefined]);
  expect(keptPauses([lamp], [{ name: "lamp", file: "lamp.md", until: T0 }, { name: "lamp", file: "lamp.md", until: T0 + 1 }], T0)).toEqual([{ name: "lamp", file: "lamp.md", until: T0 + 1 }]);
  expect(keptPauses([{ name: "mail", file: "mail.md" }, { name: "light", file: "lamp.md" }], [{ name: "lamp", file: "lamp.md" }], T0)).toEqual([{ name: "light", file: "lamp.md" }]);
});

test("a schedule that is gone is taken as renamed only when exactly one new schedule is just like it", () => {
  const lamp: Schedule = { ...MAIL, name: "lamp", file: "lamp.md" };
  const one = { ...lamp, name: "light", file: "light.md" };
  const two = { ...lamp, name: "glow", file: "glow.md" };
  expect([...renamed({ lamp: markOf(lamp) }, [one], { light: "light.md" }).entries()]).toEqual([["lamp", one]]);
  expect([...renamed({ lamp: markOf(lamp) }, [one, two], { light: "light.md", glow: "glow.md" }).entries()]).toEqual([]);
});

async function clockWith(look: (known: Known) => Promise<Scan>): Promise<CharacterTriggers> {
  return new CharacterTriggers({
    characterDir: await mkdtemp(testTmp("shore-cant-read-")), timeZone: "UTC", now: () => T0,
    settings: () => ({ enabled: true, checks: true, wakeCooldownMs: 0, checkLimitMs: 1_000, maxWakeLimitMs: 60_000 }),
    texts: () => WORDS.texts, dormant: () => false, statuses: () => [], scan: look,
    runCheck: async () => await Promise.resolve({ kind: "quiet" }), wake: () => {},
  });
}

const WORDS = { texts: new Texts(), user: "User", clock: (instant: number): string => new Date(instant).toISOString(), length: (ms: number): string => `${String(ms)} ms` };

test("a look that fails outright changes nothing: no schedule is dropped, nothing runs and nothing is said until a look works", async () => {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  try {
    let fails = false;
    const clock = await clockWith(async () => {
      if (fails) throw new Error("no workspace");
      return await Promise.resolve({ schedules: [BOAT], problems: [], holders: { boat: BOAT.file }, looked: 1, folders: [], unread: [] });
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

test("a file that goes between the listing and the read, or that is a folder now, is gone and not kept, whether the system says so with its code or only in its words", async () => {
  const gone = [
    { code: "ENOENT", message: "no such file" },
    { message: "ENOENT: no such file or directory, open '/ws/ada/mail.md'" },
    { code: "ENOTDIR", message: "not a directory" },
    { message: "ENOTDIR: not a directory, open '/ws/ada/mail.md'" },
    { code: "EISDIR", message: "is a directory" },
    { message: "EISDIR: illegal operation on a directory, read" },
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
    schedules: [MAIL], problems: [], holders: { mail: MAIL.file }, looked: shut ? 0 : 1,
    folders: shut ? [{ folder: "", why }] : [],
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

test("more schedules in a folder Shore can't look in than can be named in a line are counted, and up to five are named", async () => {
  const told = async (count: number): Promise<string[]> => {
    const all = Array.from({ length: count }, (_each, index): Schedule => ({ ...BOAT, name: `boat-${String(index + 1)}`, file: `/mnt/slow/boat-${String(index + 1)}.md` }));
    let shut = false;
    const clock = await clockWith(async () => await Promise.resolve({
      schedules: all, problems: [], holders: Object.fromEntries(all.map((each) => [each.name, each.file])), looked: shut ? 0 : count,
      folders: shut ? [{ folder: "/mnt/slow", why: "permission denied" }] : [],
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
    schedules: [MAIL], problems: [], holders: { mail: MAIL.file }, looked: unread ? 0 : 1, folders: [],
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
    schedules: [MAIL], problems: [], holders: { mail: MAIL.file }, looked: unread ? 0 : 1, folders: [],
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

test("a schedule whose file is taken away just as it is run from the Scheduled page is refused as no schedule of hers", async () => {
  await withCharacter(async ({ workspace, say, command }) => {
    await put(workspace, "mail.md", fileOf(["at: 08:00"], "Read the mail."));
    await say("hello");
    const firingOf = Object.getOwnPropertyDescriptor(CharacterTriggers.prototype, "firingOf")?.value as (this: CharacterTriggers, name: string) => ReturnType<CharacterTriggers["firingOf"]>;
    const spy = spyOn(CharacterTriggers.prototype, "firingOf").mockImplementation(async function (this: CharacterTriggers, name: string) {
      await rm(join(workspace, "mail.md"));
      return await firingOf.call(this, name);
    });
    try {
      const answer = await command("schedule_run", { name: "mail" });
      expect(answer.type === "error" ? answer.message : answer).toBe('ada has no schedule "mail".');
    } finally {
      spy.mockRestore();
    }
  }, named);
});

test("when Shore can't look for her schedules at all, the Scheduled page says so rather than breaking", async () => {
  await withCharacter(async ({ say, command }) => {
    await say("hello");
    const spy = spyOn(CharacterTriggers.prototype, "view").mockResolvedValue({ enabled: true, problems: [], listed: undefined, triggers: [] });
    try {
      const answer = await command("wakes", {});
      expect(answer.type === "error" ? answer.message : answer).toBe("Shore could not look for ada's schedules just now");
    } finally {
      spy.mockRestore();
    }
  }, named);
});

test("a schedule whose file Shore can no longer read by the time it is run from the Scheduled page is refused in the words of its status", async () => {
  await withCharacter(async ({ workspace, say, command }) => {
    await put(workspace, "mail.md", fileOf(["at: 08:00"], "Read the mail."));
    await say("hello");
    const firingOf = Object.getOwnPropertyDescriptor(CharacterTriggers.prototype, "firingOf")?.value as (this: CharacterTriggers, name: string) => ReturnType<CharacterTriggers["firingOf"]>;
    const spy = spyOn(CharacterTriggers.prototype, "firingOf").mockImplementation(async function (this: CharacterTriggers, name: string) {
      await chmod(join(workspace, "mail.md"), 0o000);
      return await firingOf.call(this, name);
    });
    try {
      const answer = await command("schedule_run", { name: "mail" });
      expect(answer.type === "error" ? answer.message : answer).toBe("Shore can't read its file (permission denied).");
    } finally {
      spy.mockRestore();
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

