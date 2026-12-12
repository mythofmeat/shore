import { expect, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import type { TriggerFiring } from "../src/autonomy/runner.ts";
import { readScheduleFile } from "../src/autonomy/schedule_file.ts";
import type { AskedNews } from "../src/autonomy/asked_wakes.ts";
import { settle, type Shut, type Unread } from "../src/autonomy/schedule_scan.ts";
import type { CheckOutcome } from "../src/autonomy/trigger_check.ts";
import { CharacterTriggers, type TriggerSettings } from "../src/autonomy/trigger_loop.ts";
import { shoreLog } from "../src/log.ts";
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
  folders: Shut[];
  unread: Unread[];
  askedNews: AskedNews[];
  lasts: Record<string, unknown>[];
  onCheck: (() => void | Promise<void>) | undefined;
  unreadable: boolean;
  settings: TriggerSettings;
  dormant: boolean;
  checks: Record<string, CheckOutcome | Error>;
  ran: [name: string, limitMs: number][];
  statuses: string[];
  lastUserAt: number | undefined;
  duringCheck: string[] | undefined;
  handed: [name: string, statusesSeen: readonly string[] | undefined][];
  heldBy: Readonly<Record<string, string>>[];
  woke: TriggerFiring[];
  moved: [string, readonly string[], readonly string[]][];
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
    unread: [],
    askedNews: [],
    lasts: [],
    onCheck: undefined,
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
    moved: [],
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
      lastUserAt: () => w.lastUserAt,
      scan: async ({ holders, last }) => {
        w.heldBy.push({ ...holders });
        w.lasts.push({ ...last });
        if (w.unreadable) throw new Error("permission denied");
        const reads = Object.keys(w.files).sort().map((path) => readScheduleFile(texts, path, w.files[path] ?? ""));
        return { ...settle(texts, reads, holders), folders: w.folders, looked: reads.length, unread: w.unread };
      },
      runCheck: async (trigger, limitMs, statusesSeen) => {
        w.ran.push([trigger.name, limitMs]);
        w.handed.push([trigger.name, statusesSeen]);
        if (w.duringCheck !== undefined) w.statuses = w.duringCheck;
        await w.onCheck?.();
        const outcome = w.checks[trigger.name] ?? { kind: "quiet" };
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
      wake: (firing) => { w.woke.push(firing); },
      askedNews: () => w.askedNews.splice(0),
      filesMoved: async (schedule, from, to) => { w.moved.push([schedule, from, to]); },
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
    "garden/walk.md": md(["at: \"09:30\"", "check: ./walk.sh", "cooldown: 10m", "between: 08:00-20:00", "files: [notes.md]", "limit: 30m"]),
  });
  expect((await w.triggers.view()).triggers.map((each) => each.fired)).toEqual([0, 0, 0]);
  expect((await w.triggers.view()).triggers.map(({ trigger: { schedule: _read, ...each } }) => each)).toEqual([
    { name: "lamp", file: "lamp.md", folder: ".", when: { kind: "every", everyMs: HOUR }, wakes: true, reason: "Trim the lamp.", check: undefined, cooldownMs: HOUR, between: undefined, files: [], limitMs: undefined },
    { name: "tide", file: "tide.md", folder: ".", when: { kind: "every", everyMs: HOUR }, wakes: false, reason: undefined, check: "tide.sh", cooldownMs: 0, between: undefined, files: [], limitMs: undefined },
    { name: "walk", file: "garden/walk.md", folder: "garden", when: { kind: "at", weekdays: [0, 1, 2, 3, 4, 5, 6], minute: 9 * 60 + 30 }, wakes: true, reason: undefined, check: "./walk.sh", cooldownMs: 10 * MINUTE, between: { startMinute: 8 * 60, endMinute: 20 * 60 }, files: ["notes.md"], limitMs: 30 * MINUTE },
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
  expect((await w.triggers.view()).listed?.listing.problems).toEqual([{ file: "tide.md", name: "tide", problem: "Its `check` can't run, because you don't have the bash tool.", made: { of: "no bash" } }]);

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

test("schedule files that don't make sense are listed as not running, after folders that couldn't be looked in, and the list follows the files", async () => {
  const w = await world({ "lamp.md": md(["cooldown: 1h"], "Trim the lamp."), "tide.md": md(["every: 1h"], "Look.") });
  await w.at(0);
  await w.at(1);
  expect((await w.triggers.view()).problems).toEqual(["`lamp.md`: It needs one of `every`, `at`, `when` and `follows`, and only one."]);
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.name)).toEqual(["tide"]);

  w.files = { "lamp.md": LAMP };
  await w.at(2);
  expect((await w.triggers.view()).problems).toEqual([]);

  w.files = { "lamp.md": md(["every: 1h"]), "ferry.md": md(["at: noon"], "r"), "a/tide.md": md(["every: 2h"], "r"), "b/tide.md": md(["every: 1h"], "r") };
  w.folders = [{ folder: "/srv/notes", why: "there is no such folder" }];
  await w.at(3);
  expect((await w.triggers.view()).problems).toEqual([
    "Shore can't look in /srv/notes: there is no such folder.",
    "`ferry.md`: `at: noon` isn't a time of day. Write one like `08:00`, or `Mon,Thu 09:30` to keep it to those days.",
    "`lamp.md`: It has nothing to tell a wake. Write text under the frontmatter, or give it a `check`.",
    "`a/tide.md`: `tide` is also the name of `b/tide.md`, so neither of them runs. Give each its own `name`.",
    "`b/tide.md`: `tide` is also the name of `a/tide.md`, so neither of them runs. Give each its own `name`.",
  ]);
  expect((await w.triggers.view()).triggers.map((each) => each.trigger.file)).toEqual([]);
  expect(w.woke).toEqual([]);
});

test("a name two files share stops both, through a restart, and once one is gone the other goes on with what is known about the schedule", async () => {
  const w = await world({ "b/lamp.md": LAMP });
  await w.at(0);
  await w.at(60);
  expect(w.woke.map((firing) => firing.file)).toEqual(["b/lamp.md"]);

  w.files = { ...w.files, "a/lamp.md": md(["every: 1h"], "Another lamp.") };
  await w.at(61);
  w.restart();
  await w.at(120);
  expect(w.woke.map((firing) => firing.file)).toEqual(["b/lamp.md"]);
  expect((await w.triggers.view()).problems).toEqual([
    "`a/lamp.md`: `lamp` is also the name of `b/lamp.md`, so neither of them runs. Give each its own `name`.",
    "`b/lamp.md`: `lamp` is also the name of `a/lamp.md`, so neither of them runs. Give each its own `name`.",
  ]);
  expect(w.heldBy.at(-1)).toEqual({ lamp: "b/lamp.md" });

  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ ...state(w.dir), holders: { lamp: "b/lamp.md", tide: 7 } }));
  expect((await w.triggers.view()).triggers).toEqual([]);
  expect(w.heldBy.at(-1)).toEqual({ lamp: "b/lamp.md" });

  w.files = { "a/lamp.md": md(["every: 1h"], "Another lamp.") };
  await w.at(121);
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ trigger: { file: "a/lamp.md", reason: "Another lamp." }, fired: 2, lastFiredAt: T0 + 121 * MINUTE, nextAt: T0 + 181 * MINUTE });
  await w.at(181);
  expect(w.woke.map((firing) => [firing.file, (firing.at - T0) / MINUTE])).toEqual([["b/lamp.md", 60], ["a/lamp.md", 121], ["a/lamp.md", 181]]);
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
  const { enabled, triggers, problems } = await w.triggers.view();
  expect({ enabled, triggers, problems }).toEqual({ enabled: true, triggers: [], problems: [] });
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

test("the list is read from the files whenever it is asked for, with wakes switched off too, where a schedule Shore hasn't started counting has run no times and has no next time, and a look that fails leaves the list it had", async () => {
  const w = await world({});
  w.settings = { ...w.settings, enabled: false };
  const off = await w.triggers.view();
  expect([off.enabled, off.triggers, off.problems]).toEqual([false, [], []]);
  w.files = { "lamp.md": LAMP };
  expect((await w.triggers.view()).triggers.map((each) => [each.trigger.name, each.fired, each.nextAt])).toEqual([["lamp", 0, undefined]]);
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
  expect((await w.triggers.view()).triggers[0]).toMatchObject({ fired: 1, lastFiredAt: T0 + HOUR, problem: undefined, nextAt: T0 + 2 * HOUR });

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
  const kept = state(w.dir) as { records: unknown; holders: unknown; last: Record<string, unknown> };
  expect([kept.records, kept.holders, Object.keys(kept.last)]).toEqual([{ lamp: { since: T0 + 100 * MINUTE, fired: 7, lastFiredAt: T0 + 100 * MINUTE } }, { lamp: "lamp.md" }, ["lamp"]]);
});

test("a check that throws doesn't stop the schedules from being looked at again", async () => {
  const w = await world({ "tide.md": md(["every: 10m", "check: tide.sh", "cooldown: 1m"]) });
  w.checks["tide"] = new Error("shutting down");
  await w.at(0);
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    await w.at(10);
    expect(said.mock.calls.map(([line]) => String(line).replace(/ at \S+ /u, " at … "))).toEqual(["shore: schedules at … failed: Error: shutting down"]);
  } finally {
    said.mockRestore();
  }
  expect(w.woke).toEqual([]);
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(11);
  expect(w.woke).toEqual([{ name: "tide", reason: "", at: T0 + 11 * MINUTE, file: "tide.md", printed: "The tide is out." }]);
});

test("a schedule's wake carries its name, file and files, with the limit it asked for held to the user's ceiling", async () => {
  const w = await world({
    "show.md": md(["every: 1h", "limit: 90m"], "The show."),
    "long.md": md(["every: 1h", "limit: 6h"], "A long sit."),
    "walk/README.md": md(["every: 1h", "files: [map.md]"], "A walk."),
    "lamp.md": LAMP,
  });
  await w.at(0);
  await w.at(60);
  expect(w.woke).toEqual([
    { name: "lamp", reason: "Trim the lamp.", at: T0 + HOUR, file: "lamp.md" },
    { name: "long", reason: "A long sit.", at: T0 + HOUR, file: "long.md", limitMs: 2 * HOUR },
    { name: "show", reason: "The show.", at: T0 + HOUR, file: "show.md", limitMs: 90 * MINUTE },
    { name: "walk", reason: "A walk.", at: T0 + HOUR, file: "walk/README.md", files: ["map.md"] },
  ]);
});

const WORDS = { texts: new Texts(), user: "User", clock: (instant: number): string => `<${String((instant - T0) / MINUTE)}>`, length: (ms: number): string => `${String(ms / MINUTE)} minutes` };

function quietly<T>(work: () => Promise<T>): Promise<T> {
  const warned = spyOn(shoreLog, "warn").mockImplementation(() => {});
  return work().finally(() => { warned.mockRestore(); });
}

test("what is kept is read back entry by entry: a bad failure, pause or last-read schedule is dropped and the rest kept", async () => {
  const w = await world({ "lamp.md": LAMP, "mail.md": md(["every: 1h"], "Read the mail.") });
  await w.at(0);
  const kept = state(w.dir);
  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({
    ...kept,
    records: { lamp: { since: T0, fired: 0, wakeFailed: { since: T0, at: "noon", error: "overloaded" } }, mail: { since: T0, fired: 0, wakeFailed: { since: "then", at: T0, error: "overloaded" } } },
    pauses: [null, { name: "lamp" }, { name: "mail", file: "mail.md" }],
    last: { ...(kept["last"] as Record<string, unknown>), bad: null, half: { name: "half" } },
  }));
  w.restart();
  const view = await w.triggers.view();
  expect(view.listed?.listing.schedules.map(({ kept: each }) => each.wakeFailed)).toEqual([undefined, undefined]);
  expect(view.listed?.listing.pauses).toEqual([{ name: "mail", file: "mail.md" }]);
  expect(Object.keys(w.lasts.at(-1) ?? {}).sort()).toEqual(["lamp", "mail"]);
});

test("wakes switched off while a check runs stop the rest of that look", async () => {
  const w = await world({ "a.md": md(["every: 1h", "check: a.sh"]), "b.md": md(["every: 1h", "check: b.sh"]) });
  await w.at(0);
  w.onCheck = () => { w.settings = { ...w.settings, enabled: false }; };
  await w.at(60);
  expect(w.ran.map(([name]) => name)).toEqual(["a"]);
});

test("a schedule whose file goes while another's check runs is not run in that look", async () => {
  const w = await world({ "a.md": md(["every: 1h", "check: a.sh"]), "b.md": md(["every: 1h", "check: b.sh"]) });
  await w.at(0);
  w.onCheck = async () => {
    delete w.files["b.md"];
    await w.triggers.view();
  };
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    await w.at(60);
    expect(said).not.toHaveBeenCalled();
  } finally {
    said.mockRestore();
  }
  expect(w.ran.map(([name]) => name)).toEqual(["a"]);
});

test("a pause is made only on a look that works and only for a schedule there is, and pausing one again leaves the others paused", async () => {
  const w = await world({ "lamp.md": LAMP, "mail.md": md(["every: 1h"], "Read the mail.") });
  await w.triggers.view();
  w.unreadable = true;
  expect(await quietly(async () => await w.triggers.pause("lamp"))).toBeUndefined();
  w.unreadable = false;
  const said = spyOn(shoreLog, "error").mockImplementation(() => {});
  try {
    expect(await w.triggers.pause("nothing")).toBeUndefined();
    expect(said).not.toHaveBeenCalled();
  } finally {
    said.mockRestore();
  }
  await w.triggers.pause("mail");
  await w.triggers.pause("lamp", T0 + HOUR);
  await w.triggers.pause("lamp");
  expect((await w.triggers.view()).listed?.listing.pauses).toEqual([{ name: "mail", file: "mail.md" }, { name: "lamp", file: "lamp.md" }]);
});

test("a schedule renamed in its file while paused is resumed by its new name after a restart, and resuming it leaves the others paused", async () => {
  const w = await world({ "lamp.md": LAMP, "mail.md": md(["every: 1h"], "Read the mail.") });
  await w.triggers.pause("lamp");
  await w.triggers.pause("mail");
  w.files["lamp.md"] = md(["every: 1h", "name: light"], "Trim the lamp.");
  w.restart();
  expect(await w.triggers.resume("light")).toBe(true);
  expect(await w.triggers.resume("light")).toBe(false);
  expect((await w.triggers.view()).listed?.listing.pauses).toEqual([{ name: "mail", file: "mail.md" }]);
});

test("a schedule renamed and changed at once keeps its pause under its new name, and a pause that has run out is let go", async () => {
  const w = await world({ "lamp.md": LAMP, "mail.md": md(["every: 1h"], "Read the mail.") });
  await w.triggers.pause("lamp");
  await w.triggers.pause("mail", T0 + MINUTE);
  w.files["lamp.md"] = md(["every: 2h", "name: light"], "Trim the wick.");
  await w.at(2);
  expect((await w.triggers.view()).listed?.listing.pauses).toEqual([{ name: "light", file: "lamp.md" }]);
});

test("a wake's end is kept for each of its schedules that is still known", async () => {
  const w = await world({ "lamp.md": LAMP });
  await w.at(0);
  await w.triggers.wakeEnded(["gone", "lamp"], "overloaded");
  expect((await w.triggers.view()).listed?.listing.schedules[0]?.kept.wakeFailed).toEqual({ since: T0, at: T0, error: "overloaded" });
});

test("one wake of a schedule is made from a fresh look, only for one that wakes, and not for one Shore can't read, which says why", async () => {
  const w = await world({ "lamp.md": LAMP, "tide.md": TIDE_CHORE });
  w.restart();
  expect(await w.triggers.firingOf("lamp")).toEqual({ name: "lamp", reason: "Trim the lamp.", at: T0, file: "lamp.md" });
  expect(await w.triggers.firingOf("tide")).toBeUndefined();
  w.unreadable = true;
  expect(await quietly(async () => await w.triggers.firingOf("lamp"))).toBeUndefined();
  w.unreadable = false;
  w.unread = [{ name: "lamp", file: "lamp.md", why: "it took longer than 5 seconds", folder: "/mnt/slow" }];
  expect(await w.triggers.firingOf("lamp")).toMatchObject({ unread: { why: "it took longer than 5 seconds", folder: "/mnt/slow" } });
});

test("what she has yet to be told of wakes she asked for waits while the look fails, and is told once one works", async () => {
  const w = await world({ "lamp.md": LAMP });
  await w.triggers.news(WORDS);
  w.askedNews.push({ about: "stopped", thread: "main", at: T0, ranMs: MINUTE });
  w.unreadable = true;
  expect(await quietly(async () => await w.triggers.news(WORDS))).toEqual([]);
  w.unreadable = false;
  expect(await w.triggers.news(WORDS)).toEqual(["[User stopped your wake in \"main\" at <0>, after 1 minutes. What it had sent was delivered, and it isn't picked up again.]"]);
});

test("a schedule that doesn't wake shows when its check last ran, and never when it last woke her", async () => {
  const w = await world({ "tide.md": TIDE_CHORE });
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(0);
  await w.at(60);
  const kept = (await w.triggers.view()).listed?.listing.schedules[0]?.kept;
  expect([kept?.lastRanAt, kept?.lastWokeAt]).toEqual([T0 + HOUR, undefined]);
});

test("a schedule whose file moves, is renamed or names other files says once what files it had and has, and one kept by an older Shore without files had none", async () => {
  const w = await world({ "lamp.md": md(["every: 1h", "files: [wick.md]"], "Trim it."), "tide.md": md(["every: 1h"], "Read it.") });
  await w.at(0);
  expect(w.moved).toEqual([]);
  w.files = { "shed/lamp.md": md(["every: 1h", "files: [wick.md]"], "Trim it."), "ebb.md": md(["every: 1h"], "Read it.") };
  await w.at(1);
  await w.at(2);
  expect(w.moved).toEqual([["ebb", ["tide.md"], ["ebb.md"]], ["lamp", ["lamp.md", "wick.md"], ["shed/lamp.md", "shed/wick.md"]]]);

  const kept = state(w.dir) as { last: Record<string, Record<string, unknown>> };
  writeDocument(join(w.dir, "triggers.json"), JSON.stringify({ ...kept, last: { ...kept.last, lamp: { ...kept.last["lamp"], files: undefined } } }));
  w.restart();
  await w.at(3);
  expect(w.moved.slice(2)).toEqual([["lamp", ["shed/lamp.md"], ["shed/lamp.md", "shed/wick.md"]]]);
});

test("a schedule renamed in its file keeps what she was told of it, and is not told it again", async () => {
  const w = await world({ "tide.md": md(["every: 1h", "check: tide.sh", "wake: false"]) });
  w.checks["tide"] = { kind: "failed", problem: "it exited with 1" };
  await w.triggers.news(WORDS);
  await w.at(0);
  await w.at(60);
  expect(await w.triggers.news(WORDS)).toHaveLength(1);
  w.files["tide.md"] = md(["every: 1h", "check: tide.sh", "wake: false", "name: ebb"]);
  expect(await w.triggers.news(WORDS)).toEqual([]);
});

const QUIET = md(["when: user_quiet", "after: 2h"], "They have gone quiet.");
const STATUS = md(["when: status_changed"], "A status changed.");
const AFTER_LAMP = md(["follows: LAMP"], "The lamp is done.");

function recordsIn(dir: string): Record<string, Record<string, unknown>> {
  return state(dir)["records"] as Record<string, Record<string, unknown>>;
}

test("a schedule for the user's quiet runs once each time they have gone that long without writing, through a restart, and never before they have written", async () => {
  const w = await world({ "quiet.md": QUIET });
  await w.at(0);
  await w.at(500);
  expect(w.woke).toEqual([]);
  expect((await w.triggers.view()).triggers[0]?.nextAt).toBeUndefined();
  w.lastUserAt = T0 + 600 * MINUTE;
  expect((await w.triggers.view()).triggers[0]?.nextAt).toBe(T0 + 720 * MINUTE);
  await w.at(719);
  expect(w.woke).toEqual([]);
  await w.at(720);
  expect(w.woke).toEqual([{ name: "quiet", reason: "They have gone quiet.", at: T0 + 720 * MINUTE, file: "quiet.md" }]);
  expect(recordsIn(w.dir)["quiet"]?.["quietFor"]).toBe(T0 + 600 * MINUTE);
  expect((await w.triggers.view()).triggers[0]?.nextAt).toBeUndefined();
  w.restart();
  await w.at(900);
  expect(w.woke).toHaveLength(1);
  w.lastUserAt = T0 + 1000 * MINUTE;
  await w.at(1119);
  expect(w.woke).toHaveLength(1);
  await w.at(1120);
  expect(w.woke).toHaveLength(2);
  await w.at(1121);
  expect(w.woke).toHaveLength(2);
});

test("a schedule for status changes runs once after each change, waits out its cooldown with the change kept, and is set off by no other kind of schedule's news", async () => {
  const w = await world({ "status.md": md(["when: status_changed", "cooldown: 1h"], "A status changed."), "quiet.md": QUIET, "lamp.md": LAMP, "after.md": AFTER_LAMP });
  w.lastUserAt = T0;
  await w.triggers.statusChanged();
  expect(recordsIn(w.dir)["status"]?.["pending"]).toBe(true);
  expect([recordsIn(w.dir)["quiet"]?.["pending"], recordsIn(w.dir)["lamp"]?.["pending"], recordsIn(w.dir)["after"]?.["pending"]]).toEqual([undefined, undefined, undefined]);
  w.restart();
  await w.at(1);
  expect(w.woke.map((each) => [each.name, each.at])).toEqual([["status", T0 + MINUTE]]);
  expect(recordsIn(w.dir)["status"]?.["pending"]).toBeUndefined();
  await w.at(2);
  expect(w.woke).toHaveLength(1);
  await w.triggers.statusChanged();
  await w.at(30);
  expect(w.woke).toHaveLength(1);
  expect((await w.triggers.view()).triggers.find((each) => each.trigger.name === "status")?.nextAt).toBe(T0 + 61 * MINUTE);
  await w.at(61);
  expect(w.woke.filter((each) => each.name === "status").map((each) => each.at)).toEqual([T0 + MINUTE, T0 + 61 * MINUTE]);
  await w.triggers.wakeEnded(["quiet"], undefined);
  await w.at(62);
  expect(w.woke.map((each) => each.name)).toEqual(["status", "lamp", "status"]);
});

test("a status change is kept for a schedule Shore hasn't looked at yet, not while wakes are off, and is passed over while the character is dormant", async () => {
  const off = await world({ "status.md": STATUS });
  off.settings = { ...off.settings, enabled: false };
  await off.triggers.statusChanged();
  off.settings = { ...off.settings, enabled: true };
  await off.at(1);
  expect(off.woke).toEqual([]);

  const asleep = await world({ "status.md": STATUS });
  asleep.dormant = true;
  await asleep.triggers.statusChanged();
  await asleep.at(1);
  asleep.dormant = false;
  await asleep.at(2);
  expect(asleep.woke).toEqual([]);
  await asleep.triggers.statusChanged();
  await asleep.at(3);
  expect(asleep.woke).toHaveLength(1);
});

test("a schedule that follows another runs once that one's wake is over, or once a chore's check has printed, and not for a chore that stayed quiet", async () => {
  const w = await world({ "lamp.md": LAMP, "after.md": AFTER_LAMP, "tide.md": TIDE_CHORE, "ebb.md": md(["follows: tide"], "The tide has turned.") });
  await w.at(0);
  await w.at(60);
  expect(w.woke.map((each) => each.name)).toEqual(["lamp"]);
  expect(w.ran).toEqual([["tide", 60_000]]);
  await w.at(61);
  expect(w.woke.map((each) => each.name)).toEqual(["lamp"]);
  expect((await w.triggers.view()).listed?.listing.schedules.find(({ schedule }) => schedule.name === "after")?.kept.nextAt).toBeUndefined();
  await w.triggers.wakeEnded(["lamp"], "overloaded");
  await w.at(62);
  expect(w.woke.map((each) => each.name)).toEqual(["lamp", "after"]);
  await w.at(63);
  expect(w.woke).toHaveLength(2);

  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(120);
  await w.at(121);
  expect(w.woke.map((each) => each.name)).toEqual(["lamp", "after", "lamp", "ebb"]);
});

test("the list says a schedule that waits for something has its next run when that happens", async () => {
  const w = await world({ "after.md": AFTER_LAMP, "lamp.md": LAMP });
  await w.at(0);
  const { listed } = await w.triggers.view();
  const after = listed?.listing.schedules.find(({ schedule }) => schedule.name === "after");
  expect(after?.kept).toEqual({});
});

test("a schedule for status changes keeps the statuses on when Shore first sees it, so its first check is told what changed since, and one waiting for quiet doesn't", async () => {
  const w = await world({ "status.md": md(["when: status_changed", "check: status.sh"]), "tide.md": md(["every: 1h", "check: tide.sh"]), "quiet.md": md(["when: user_quiet", "after: 8h", "check: quiet.sh"]) });
  w.statuses = ["home"];
  await w.at(0);
  expect([recordsIn(w.dir)["status"]?.["statusesSeen"], recordsIn(w.dir)["tide"]?.["statusesSeen"], recordsIn(w.dir)["quiet"]?.["statusesSeen"]]).toEqual([["home"], undefined, undefined]);
  w.statuses = ["home", "asleep"];
  await w.at(1);
  expect(recordsIn(w.dir)["status"]?.["statusesSeen"]).toEqual(["home"]);
  await w.triggers.statusChanged();
  await w.at(2);
  expect(w.handed).toEqual([["status", ["home"]]]);
});

test("a schedule told of its news before Shore has looked at it counts one run once it runs: a status schedule told of a change, and a follower that appeared as its chore printed", async () => {
  const w = await world({ "status.md": STATUS, "tide.md": TIDE_CHORE });
  await w.triggers.statusChanged();
  w.checks["tide"] = { kind: "fired", output: "The tide is out." };
  await w.at(0);
  w.files["wave.md"] = md(["follows: tide"], "The tide has turned.");
  await w.at(60);
  await w.at(61);
  expect([w.woke.map((each) => each.name), recordsIn(w.dir)["status"]?.["fired"], recordsIn(w.dir)["wave"]?.["fired"]]).toEqual([["status", "wave"], 1, 1]);
});
