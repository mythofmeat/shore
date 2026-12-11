import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import type { TriggerFiring } from "../src/autonomy/runner.ts";
import { readScheduleFile } from "../src/autonomy/schedule_file.ts";
import { settle, type Problem } from "../src/autonomy/schedule_scan.ts";
import type { CheckOutcome } from "../src/autonomy/trigger_check.ts";
import { CharacterTriggers, type TriggerSettings } from "../src/autonomy/trigger_loop.ts";
import { readDocument, writeDocument } from "../src/storage/documents.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 9, 30, 12);

interface World {
  dir: string;
  now: number;
  files: Record<string, string>;
  folders: Problem[];
  unreadable: boolean;
  settings: TriggerSettings;
  dormant: boolean;
  checks: Record<string, CheckOutcome | Error>;
  ran: [name: string, limitMs: number][];
  statuses: string[];
  duringCheck: string[] | undefined;
  handed: [name: string, statusesSeen: readonly string[] | undefined][];
  heldBy: Readonly<Record<string, string>>[];
  woke: TriggerFiring[];
  triggers: CharacterTriggers;
  at: (minutes: number) => Promise<void>;
  restart: () => void;
}

async function world(files: Record<string, string>, dir?: string): Promise<World> {
  const texts = new Texts();
  const w = {
    dir: dir ?? join(await mkdtemp(testTmp("shore-schedule-loop-")), "ada"),
    now: T0,
    files,
    folders: [],
    unreadable: false,
    settings: { enabled: true, checks: true, wakeCooldownMs: HOUR, checkLimitMs: 60_000, maxWakeLimitMs: 2 * HOUR, off: [] as string[] },
    dormant: false,
    checks: {},
    ran: [],
    statuses: [],
    duringCheck: undefined,
    handed: [],
    heldBy: [],
    woke: [],
  } as unknown as World;
  w.restart = () => {
    w.triggers = new CharacterTriggers({
      characterDir: w.dir,
      timeZone: "UTC",
      now: () => w.now,
      settings: () => w.settings,
      texts: () => texts,
      dormant: () => w.dormant,
      statuses: () => [...w.statuses],
      scan: async (holders) => {
        w.heldBy.push({ ...holders });
        if (w.unreadable) throw new Error("permission denied");
        const reads = Object.keys(w.files).sort().map((path) => readScheduleFile(texts, path, w.files[path] ?? ""));
        return { ...settle(texts, reads, holders), folders: w.folders, looked: reads.length };
      },
      runCheck: async (trigger, limitMs, statusesSeen) => {
        w.ran.push([trigger.name, limitMs]);
        w.handed.push([trigger.name, statusesSeen]);
        if (w.duringCheck !== undefined) w.statuses = w.duringCheck;
        const outcome = w.checks[trigger.name] ?? { kind: "quiet" };
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
      wake: (firing) => { w.woke.push(firing); },
    });
  };
  w.restart();
  w.at = async (minutes) => {
    w.now = T0 + minutes * MINUTE;
    await w.triggers.tick();
  };
  return w;
}

function md(settings: readonly string[], text = ""): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

const LAMP = md(["every: 1h"], "Trim the lamp.");
const TIDE_CHORE = md(["every: 1h", "check: tide.sh", "wake: false"]);

function state(dir: string): Record<string, unknown> {
  return JSON.parse(readDocument(join(dir, "triggers.json")) ?? "{}") as Record<string, unknown>;
}

test("a schedule starts counting when Shore first sees it, runs when its time comes, and counts again from there", async () => {
  const w = await world({ "lamp.md": LAMP });
  await w.at(0);
  await w.at(59);
  expect(w.woke).toEqual([]);
  await w.at(60);
  expect(w.woke).toEqual([{ name: "lamp", reason: "Trim the lamp.", at: T0 + HOUR, file: "lamp.md" }]);
  await w.at(60);
  await w.at(119);
  expect(w.woke).toHaveLength(1);
  await w.at(120);
  expect(w.woke).toHaveLength(2);
  expect(w.ran).toEqual([]);
});

test("the list shows each schedule as its file has it, with the cooldown a wake gets when its file names none and none for one that doesn't wake", async () => {
  const w = await world({
    "lamp.md": LAMP,
    "tide.md": TIDE_CHORE,
    "garden/walk.md": md(["at: \"09:30\"", "check: ./walk.sh", "cooldown: 10m", "between: 08:00-20:00", "thread: garden", "limit: 30m"]),
  });
  expect((await w.triggers.view()).triggers.map((each) => each.trigger)).toEqual([
    { name: "lamp", file: "lamp.md", folder: ".", when: { kind: "every", everyMs: HOUR }, wakes: true, reason: "Trim the lamp.", check: undefined, cooldownMs: HOUR, between: undefined, thread: undefined, limitMs: undefined },
    { name: "tide", file: "tide.md", folder: ".", when: { kind: "every", everyMs: HOUR }, wakes: false, reason: undefined, check: "tide.sh", cooldownMs: 0, between: undefined, thread: undefined, limitMs: undefined },
    { name: "walk", file: "garden/walk.md", folder: "garden", when: { kind: "at", weekdays: [0, 1, 2, 3, 4, 5, 6], minute: 9 * 60 + 30 }, wakes: true, reason: undefined, check: "./walk.sh", cooldownMs: 10 * MINUTE, between: { startMinute: 8 * 60, endMinute: 20 * 60 }, thread: "garden", limitMs: 30 * MINUTE },
  ]);
  w.settings = { ...w.settings, wakeCooldownMs: 3 * HOUR };
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.cooldownMs)).toEqual([3 * HOUR, 0, 10 * MINUTE]);
});

test("nothing runs while wakes are off, and what comes due while the character is dormant is passed over, not saved up", async () => {
  const off = await world({ "lamp.md": LAMP });
  off.settings = { ...off.settings, enabled: false };
  await off.at(0);
  await off.at(60);
  expect(off.woke).toEqual([]);
  expect(off.heldBy).toEqual([]);
  off.settings = { ...off.settings, enabled: true };
  await off.at(61);
  await off.at(120);
  expect(off.woke).toEqual([]);
  await off.at(121);
  expect(off.woke).toHaveLength(1);

  const asleep = await world({ "lamp.md": LAMP, "tide.md": TIDE_CHORE });
  asleep.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await asleep.at(0);
  asleep.dormant = true;
  await asleep.at(60);
  await asleep.at(200);
  expect(asleep.woke).toEqual([]);
  expect(asleep.ran).toEqual([]);
  asleep.dormant = false;
  await asleep.at(201);
  await asleep.at(259);
  expect(asleep.woke).toEqual([]);
  expect(asleep.ran).toEqual([]);
  await asleep.at(260);
  expect(asleep.woke).toEqual([{ name: "lamp", reason: "Trim the lamp.", at: T0 + 260 * MINUTE, file: "lamp.md" }]);
  expect(asleep.ran).toEqual([["tide", 60_000]]);
  expect((await asleep.triggers.view()).triggers.map((each) => [each.trigger.name, each.fired])).toEqual([["lamp", 1], ["tide", 1]]);
});

test("a schedule that comes due during its cooldown waits for it to end, and its check isn't run until then", async () => {
  const w = await world({ "tide.md": md(["every: 15m", "check: tide.sh"]) });
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(0);
  await w.at(15);
  expect(w.woke).toEqual([{ name: "tide", reason: "", at: T0 + 15 * MINUTE, file: "tide.md", printed: "The tide is out." }]);
  await w.at(30);
  await w.at(45);
  await w.at(74);
  expect(w.ran).toEqual([["tide", 60_000]]);
  await w.at(75);
  expect(w.ran).toHaveLength(2);
  expect(w.woke).toHaveLength(2);
  await w.at(76);
  expect(w.ran).toHaveLength(2);
});

test("a schedule with a check isn't run for a character without the bash tool, which the list of schedules says, and runs once it has the tool", async () => {
  const w = await world({ "tide.md": md(["every: 1h", "check: tide.sh"]), "lamp.md": LAMP });
  w.settings = { ...w.settings, checks: false };
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(0);
  await w.at(60);
  await w.at(120);
  expect(w.ran).toEqual([]);
  expect(w.woke.map((firing) => firing.name)).toEqual(["lamp", "lamp"]);
  expect((await w.triggers.view()).problems).toEqual(["`tide.md`: Its `check` can't run, because you don't have the bash tool."]);
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.name)).toEqual(["lamp"]);

  w.settings = { ...w.settings, checks: true };
  await w.at(121);
  await w.at(181);
  expect(w.ran).toEqual([["tide", 60_000]]);
  expect((await w.triggers.view()).problems).toEqual([]);
  expect(w.woke.filter((firing) => firing.name === "tide")).toEqual([{ name: "tide", reason: "", at: T0 + 181 * MINUTE, file: "tide.md", printed: "The tide is out." }]);
});

test("a quiet check does nothing, and one that prints wakes the character with the file's text and what the check printed", async () => {
  const w = await world({ "tide.md": md(["every: 1h", "check: tide.sh"], "Look at the shore.") });
  await w.at(0);
  await w.at(60);
  expect(w.ran).toHaveLength(1);
  expect(w.woke).toEqual([]);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 0, lastFiredAt: undefined, checkedAt: T0 + HOUR });
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(119);
  expect(w.ran).toHaveLength(1);
  await w.at(120);
  expect(w.woke).toEqual([{ name: "tide", reason: "Look at the shore.", at: T0 + 2 * HOUR, file: "tide.md", printed: "The tide is out." }]);
});

test("when a check last ran is kept, whether it printed, stayed quiet or failed, and through a restart, and a schedule with no check has no such time", async () => {
  const w = await world({ "tide.md": TIDE_CHORE, "lamp.md": LAMP });
  const checked = async (): Promise<(number | undefined)[]> => (await w.triggers.view()).triggers.map((each) => each.checkedAt);
  const tide = async (): Promise<unknown> => (await w.triggers.view()).triggers[1];
  await w.at(0);
  expect(await checked()).toEqual([undefined, undefined]);
  await w.at(60);
  expect(await checked()).toEqual([undefined, T0 + HOUR]);
  expect(await tide()).toMatchObject({ fired: 0, lastFiredAt: undefined, problem: undefined });

  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(120);
  expect(await tide()).toMatchObject({ fired: 1, lastFiredAt: T0 + 2 * HOUR, checkedAt: T0 + 2 * HOUR });

  w.checks["tide"] = { kind: "failed", problem: "it exited with status 2" };
  await w.at(180);
  expect(await tide()).toMatchObject({ problem: "it exited with status 2", fired: 1, lastFiredAt: T0 + 2 * HOUR, checkedAt: T0 + 3 * HOUR });
  w.restart();
  await w.at(181);
  expect(await checked()).toEqual([undefined, T0 + 3 * HOUR]);
  expect(await tide()).toMatchObject({ problem: "it exited with status 2" });

  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ records: { tide: { since: T0 + 181 * MINUTE, fired: 1, checkedAt: "then", problem: 2 } }, holders: {} }));
  await w.at(182);
  expect(await checked()).toEqual([undefined, undefined]);
  expect(await tide()).toMatchObject({ problem: undefined, fired: 1 });
});

test("a failing check is kept with what went wrong until it works again, and nobody is woken for it", async () => {
  const w = await world({ "tide.md": md(["every: 10m", "check: tide.sh"], "Look at the shore.") });
  const tide = async (): Promise<unknown> => (await w.triggers.view()).triggers[0];
  w.checks["tide"] = { kind: "failed", problem: "it exited with status 2" };
  await w.at(0);
  await w.at(10);
  expect(await tide()).toMatchObject({ problem: "it exited with status 2", fired: 0, lastFiredAt: undefined, nextAt: T0 + 20 * MINUTE });
  await w.at(20);
  expect(w.ran).toHaveLength(2);
  expect(await tide()).toMatchObject({ problem: "it exited with status 2", fired: 0, checkedAt: T0 + 20 * MINUTE });

  w.checks["tide"] = { kind: "quiet" };
  await w.at(30);
  expect(await tide()).toMatchObject({ problem: undefined, fired: 0 });
  w.checks["tide"] = { kind: "failed", problem: "it was still running at its time limit and was stopped" };
  await w.at(40);
  expect(await tide()).toMatchObject({ problem: "it was still running at its time limit and was stopped" });
  expect(w.woke).toEqual([]);

  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(50);
  expect(await tide()).toMatchObject({ problem: undefined, fired: 1, lastFiredAt: T0 + 50 * MINUTE });
  expect(w.woke).toEqual([{ name: "tide", reason: "Look at the shore.", at: T0 + 50 * MINUTE, file: "tide.md", printed: "The tide is out." }]);
});

test("a schedule that doesn't wake runs its check each time it comes due, and wakes nobody whatever the check prints", async () => {
  const w = await world({ "tide.md": md(["every: 10m", "check: tide.sh", "wake: false"]) });
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(0);
  await w.at(10);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 1, lastFiredAt: T0 + 10 * MINUTE });
  w.checks["tide"] = { kind: "fired", output: "The tide is in." };
  await w.at(20);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 2, lastFiredAt: T0 + 20 * MINUTE });
  expect(w.ran).toEqual([["tide", 60_000], ["tide", 60_000]]);
  expect(w.woke).toEqual([]);
});

test("a schedule that comes due outside its hours is skipped, not held until they open", async () => {
  const w = await world({ "lamp.md": md(["every: 1h", "between: 14:30-16:00"], "Trim the lamp.") });
  const next = async (): Promise<number | undefined> => (await w.triggers.view()).triggers[0]?.nextAt;
  await w.at(0);
  expect(await next()).toBe(T0 + 3 * HOUR);
  await w.at(60);
  await w.at(120);
  await w.at(150);
  await w.at(179);
  expect(w.woke).toEqual([]);
  await w.at(180);
  expect(w.woke).toEqual([{ name: "lamp", reason: "Trim the lamp.", at: T0 + 3 * HOUR, file: "lamp.md" }]);
  expect(await next()).toBe(T0 + 27 * HOUR);
  await w.at(240);
  await w.at(241);
  expect(w.woke).toHaveLength(1);
});

test("a schedule whose times never fall inside its hours has no next time, and one whose times reach its hours later has that one", async () => {
  const w = await world({
    "daily.md": md(["every: 24h", "between: 14:30-16:00"], "Daily."),
    "supper.md": md(["at: \"13:30\"", "between: 14:30-16:00"], "Supper."),
    "rounds.md": md(["every: 45m", "between: 14:30-16:00"], "Rounds."),
  });
  await w.at(0);
  expect((await w.triggers.view()).triggers.map((each) => [each.trigger.name, each.nextAt])).toEqual([
    ["daily", undefined], ["rounds", T0 + 3 * HOUR], ["supper", undefined],
  ]);
});

test("a schedule for a time of day runs at that time, and once, late, if Shore wasn't looking then", async () => {
  const w = await world({ "supper.md": md(["at: \"13:30\"", "cooldown: 1m"], "Supper.") });
  await w.at(0);
  expect((await w.triggers.view()).triggers[0]?.nextAt).toBe(T0 + 90 * MINUTE);
  await w.at(89);
  expect(w.woke).toEqual([]);
  await w.at(90);
  expect(w.woke).toEqual([{ name: "supper", reason: "Supper.", at: T0 + 90 * MINUTE, file: "supper.md" }]);
  await w.at(3 * 24 * 60 + 100);
  expect(w.woke).toHaveLength(2);
  await w.at(3 * 24 * 60 + 101);
  expect(w.woke).toHaveLength(2);
});

test("each check is handed the statuses on when it last ran, kept through a failed check and a restart, and a schedule with no check keeps none", async () => {
  const w = await world({
    "lamp.md": md(["every: 1h", "check: lamp.sh", "wake: false"]),
    "tide.md": md(["every: 30m", "check: tide.sh", "wake: false"]),
    "walk.md": md(["every: 1h"], "A walk."),
  });
  w.statuses = ["home"];
  await w.at(0);
  w.statuses = ["home", "sick"];
  await w.at(30);
  expect(w.handed).toEqual([["tide", undefined]]);

  w.statuses = ["in bed"];
  w.checks["tide"] = { kind: "fired", output: "Out." };
  await w.at(60);
  expect(w.handed.slice(1)).toEqual([["lamp", undefined], ["tide", ["home", "sick"]]]);

  w.statuses = ["out"];
  w.checks["tide"] = { kind: "failed", problem: "it exited with status 2" };
  await w.at(90);
  expect(w.handed.slice(3)).toEqual([["tide", ["in bed"]]]);
  w.checks["tide"] = { kind: "quiet" };
  w.duringCheck = ["back"];
  await w.at(120);
  expect(w.handed.slice(4)).toEqual([["lamp", ["in bed"]], ["tide", ["in bed"]]]);
  expect(w.statuses).toEqual(["back"]);
  w.duringCheck = undefined;

  w.restart();
  await w.at(150);
  expect(w.handed.slice(6)).toEqual([["tide", ["back"]]]);
  const records = state(w.dir)["records"] as Record<string, Record<string, unknown>>;
  expect(records["walk"]).toEqual({ since: T0 + 2 * HOUR, fired: 2, lastFiredAt: T0 + 2 * HOUR });
  expect(records["lamp"]?.["statusesSeen"]).toEqual(["out"]);

  for (const [kept, handed] of [[["home", 5, null], ["home"]], ["home", undefined]] as const) {
    writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ records: { tide: { since: T0, fired: 0, statusesSeen: kept } }, holders: { tide: "tide.md" } }));
    w.handed.length = 0;
    await w.at(200);
    expect(w.handed.filter(([name]) => name === "tide")).toEqual([["tide", handed]]);
  }
});

test("a schedule switched off doesn't run or run its check until it is switched back on", async () => {
  const w = await world({ "tide.md": md(["every: 10m", "check: tide.sh", "wake: false"]), "lamp.md": md(["every: 10m", "cooldown: 1m"], "Trim the lamp.") });
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  w.settings = { ...w.settings, off: ["tide"] };
  await w.at(0);
  await w.at(10);
  expect(w.ran).toEqual([]);
  expect(w.woke.map((firing) => firing.name)).toEqual(["lamp"]);
  expect((await w.triggers.view()).triggers.map((each) => [each.trigger.name, each.off, each.fired, each.nextAt])).toEqual([["lamp", false, 1, T0 + 20 * MINUTE], ["tide", true, 0, undefined]]);
  w.settings = { ...w.settings, off: [] };
  await w.at(11);
  await w.at(20);
  expect(w.ran).toEqual([]);
  await w.at(21);
  expect(w.ran).toEqual([["tide", 60_000]]);
});

test("schedule files that don't make sense are listed as not running, after folders that couldn't be looked in, and the list follows the files", async () => {
  const w = await world({ "lamp.md": md(["cooldown: 1h"], "Trim the lamp."), "tide.md": md(["every: 1h"], "Look.") });
  await w.at(0);
  await w.at(1);
  expect((await w.triggers.view()).problems).toEqual(["`lamp.md`: It needs one of `every` and `at`, and not both."]);
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.name)).toEqual(["tide"]);

  w.files = { "lamp.md": LAMP };
  await w.at(2);
  expect((await w.triggers.view()).problems).toEqual([]);

  w.files = { "lamp.md": md(["every: 1h"]), "ferry.md": md(["at: noon"], "r"), "a/tide.md": md(["every: 2h"], "r"), "b/tide.md": md(["every: 1h"], "r") };
  w.folders = [{ file: "/srv/notes", name: "", problem: "`/srv/notes` isn't a folder." }];
  await w.at(3);
  expect((await w.triggers.view()).problems).toEqual([
    "`/srv/notes` isn't a folder.",
    "`ferry.md`: `at: noon` isn't a time of day. Write one like `08:00`, or `Mon,Thu 09:30` to keep it to those days.",
    "`lamp.md`: It has nothing to tell a wake. Write text under the frontmatter, or give it a `check`.",
    "`b/tide.md`: `tide` is already the name of `a/tide.md`, which keeps it. Give this one another `name`.",
  ]);
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.file)).toEqual(["a/tide.md"]);
  expect(w.woke).toEqual([]);
});

test("a name stays with the file that had it first, through a restart, and passes to another file once that one is gone, with what is known about it", async () => {
  const w = await world({ "b/lamp.md": LAMP });
  await w.at(0);
  await w.at(60);
  expect(w.woke.map((firing) => firing.file)).toEqual(["b/lamp.md"]);

  w.files = { ...w.files, "a/lamp.md": md(["every: 1h"], "Another lamp.") };
  await w.at(61);
  w.restart();
  await w.at(120);
  expect(w.woke.map((firing) => firing.file)).toEqual(["b/lamp.md", "b/lamp.md"]);
  expect((await w.triggers.view()).problems).toEqual(["`a/lamp.md`: `lamp` is already the name of `b/lamp.md`, which keeps it. Give this one another `name`."]);
  expect(w.heldBy.at(-1)).toEqual({ lamp: "b/lamp.md" });

  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ ...state(w.dir), holders: { lamp: "b/lamp.md", tide: 7 } }));
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.file)).toEqual(["b/lamp.md"]);
  expect(w.heldBy.at(-1)).toEqual({ lamp: "b/lamp.md" });

  w.files = { "a/lamp.md": md(["every: 1h"], "Another lamp.") };
  await w.at(121);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ trigger: { file: "a/lamp.md", reason: "Another lamp." }, fired: 2, lastFiredAt: T0 + 2 * HOUR, nextAt: T0 + 3 * HOUR });
  await w.at(180);
  expect(w.woke.map((firing) => firing.file)).toEqual(["b/lamp.md", "b/lamp.md", "a/lamp.md"]);
  expect(state(w.dir)["holders"]).toEqual({ lamp: "a/lamp.md" });
});

test("a schedule whose file is broken for a while keeps what is known about it, and one renamed only in case is the same schedule", async () => {
  const w = await world({ "lamp.md": md(["every: 1h", "name: Lamp"], "Trim the lamp.") });
  await w.at(0);
  await w.at(60);
  expect(w.woke.map((firing) => firing.name)).toEqual(["Lamp"]);

  w.files = { "lamp.md": md(["every: soon", "name: Lamp"], "Trim the lamp.") };
  await w.at(61);
  await w.at(120);
  expect(w.woke).toHaveLength(1);
  expect((await w.triggers.view()).problems).toEqual(["`lamp.md`: `every: soon` isn't a length of time. Write one like `30m`, `2h` or `1d`."]);

  w.files = { "lamp.md": md(["every: 1h", "name: LAMP"], "Trim the lamp.") };
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ trigger: { name: "LAMP" }, fired: 1, lastFiredAt: T0 + HOUR, nextAt: T0 + 2 * HOUR });
  await w.at(121);
  expect(w.woke.map((firing) => firing.name)).toEqual(["Lamp", "LAMP"]);
  expect(Object.keys(state(w.dir)["records"] as object)).toEqual(["lamp"]);
});

test("an edited file is picked up at the next look, a schedule taken out and put back starts over, and a look that fails runs nothing and forgets nothing", async () => {
  const w = await world({});
  await w.at(0);
  expect((await w.triggers.view())).toEqual({ enabled: true, triggers: [], problems: [] });
  w.files = { "lamp.md": LAMP };
  await w.at(10);
  await w.at(69);
  expect(w.woke).toEqual([]);
  await w.at(70);
  expect(w.woke).toHaveLength(1);

  w.files = {};
  await w.at(71);
  w.files = { "lamp.md": LAMP };
  await w.at(72);
  await w.at(131);
  expect(w.woke).toHaveLength(1);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 0, lastFiredAt: undefined, nextAt: T0 + 132 * MINUTE });

  w.unreadable = true;
  await w.at(132);
  await w.at(140);
  expect(w.woke).toHaveLength(1);
  w.unreadable = false;
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 0, nextAt: T0 + 132 * MINUTE });
  await w.at(141);
  expect(w.woke).toHaveLength(2);

  w.settings = { ...w.settings, wakeCooldownMs: 3 * HOUR };
  await w.at(201);
  expect(w.woke).toHaveLength(2);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 1, lastFiredAt: T0 + 141 * MINUTE, nextAt: T0 + 321 * MINUTE });
});

test("the list is read from the files whenever it is asked for, with wakes switched off too, and a look that fails leaves the list it had", async () => {
  const w = await world({});
  w.settings = { ...w.settings, enabled: false };
  expect(await w.triggers.view()).toEqual({ enabled: false, triggers: [], problems: [] });
  w.files = { "lamp.md": LAMP };
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.name)).toEqual(["lamp"]);
  w.unreadable = true;
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.name)).toEqual(["lamp"]);
  w.unreadable = false;
  w.files = {};
  expect((await w.triggers.view()).triggers).toEqual([]);
  expect(w.woke).toEqual([]);
});

test("what is known about each schedule survives a restart, and state that can't be read starts over", async () => {
  const w = await world({ "lamp.md": LAMP });
  await w.at(0);
  w.restart();
  await w.at(59);
  expect(w.woke).toEqual([]);
  await w.at(60);
  expect(w.woke).toHaveLength(1);
  w.restart();
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 1, lastFiredAt: T0 + HOUR, nextAt: T0 + 2 * HOUR });
  await w.at(61);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 1, lastFiredAt: T0 + HOUR, off: false, problem: undefined, nextAt: T0 + 2 * HOUR });

  writeDocument(join(w.dir, "triggers.json"), "{not json");
  await w.at(120);
  expect(w.woke).toHaveLength(1);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 0, nextAt: T0 + 180 * MINUTE });
  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ records: { lamp: { since: "then", fired: 1 }, gone: 5 }, problems: "none" }));
  await w.at(121);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 0, nextAt: T0 + 181 * MINUTE });
  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ records: { gone: null, lamp: { since: T0 + 100 * MINUTE, fired: 7, lastFiredAt: T0 + 100 * MINUTE } } }));
  await w.at(122);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 7, lastFiredAt: T0 + 100 * MINUTE, nextAt: T0 + 160 * MINUTE });
  expect(state(w.dir)).toEqual({ records: { lamp: { since: T0 + 100 * MINUTE, fired: 7, lastFiredAt: T0 + 100 * MINUTE } }, holders: { lamp: "lamp.md" } });
});

test("a check that throws doesn't stop the schedules from being looked at again", async () => {
  const w = await world({ "tide.md": md(["every: 10m", "check: tide.sh", "cooldown: 1m"]) });
  w.checks["tide"] = new Error("shutting down");
  await w.at(0);
  await w.at(10);
  expect(w.woke).toEqual([]);
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(11);
  expect(w.woke).toEqual([{ name: "tide", reason: "", at: T0 + 11 * MINUTE, file: "tide.md", printed: "The tide is out." }]);
});

test("a schedule's wake says which thread to wake the character in, with the limit it asked for held to the user's ceiling", async () => {
  const w = await world({
    "show.md": md(["every: 1h", "thread: ring", "limit: 90m"], "The show."),
    "long.md": md(["every: 1h", "thread: bench", "limit: 6h"], "A long sit."),
    "walk.md": md(["every: 1h", "thread: garden"], "A walk."),
    "lamp.md": LAMP,
  });
  await w.at(0);
  await w.at(60);
  expect(w.woke).toEqual([
    { name: "lamp", reason: "Trim the lamp.", at: T0 + HOUR, file: "lamp.md" },
    { name: "long", reason: "A long sit.", at: T0 + HOUR, file: "long.md", thread: "bench", limitMs: 2 * HOUR },
    { name: "show", reason: "The show.", at: T0 + HOUR, file: "show.md", thread: "ring", limitMs: 90 * MINUTE },
    { name: "walk", reason: "A walk.", at: T0 + HOUR, file: "walk.md", thread: "garden" },
  ]);
});
