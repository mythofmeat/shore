import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { readScheduleFile } from "../src/autonomy/schedule_file.ts";
import { settle } from "../src/autonomy/schedule_scan.ts";
import { schedulesOf, type TriggersView, type TriggerView } from "../src/autonomy/trigger_loop.ts";
import { loadConfig } from "../src/config/loader.ts";
import { configSchema } from "../src/config/schema.ts";
import { handleListTriggers } from "../src/tools/list_triggers.ts";
import { rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";
import { coolingDown, inItsHours, nextAt, scheduledAt, type Trigger } from "../src/autonomy/triggers.ts";
import { Texts } from "../src/texts/texts.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WEEK = [0, 1, 2, 3, 4, 5, 6];
const HEADING = "Your schedules: the markdown files with a `scheduled` section in their frontmatter.";

function utc(day: number, hour: number, minute = 0): number {
  return Date.UTC(2026, 9, day, hour, minute);
}

function schedules(files: Record<string, string>): { triggers: Trigger[]; problems: string[] } {
  const texts = new Texts();
  const reads = Object.entries(files).map(([path, content]) => readScheduleFile(texts, path, content));
  return schedulesOf(texts, { ...settle(texts, reads, {}), folders: [], looked: reads.length }, { checks: true, wakeCooldownMs: HOUR });
}

function file(settings: readonly string[], text = "r"): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

test("the next time for `at` is the first one strictly later, today if it hasn't passed", () => {
  const daily = { kind: "at", weekdays: WEEK, minute: 20 * 60 } as const;
  expect(nextAt(daily, utc(30, 12), "UTC")).toBe(utc(30, 20));
  expect(nextAt(daily, utc(30, 20) - 1, "UTC")).toBe(utc(30, 20));
  expect(nextAt(daily, utc(30, 20), "UTC")).toBe(utc(31, 20));
  expect(nextAt(daily, utc(30, 20, 1), "UTC")).toBe(utc(31, 20));
  expect(nextAt({ ...daily, minute: 9 * 60 + 5 }, utc(30, 12), "UTC")).toBe(utc(31, 9, 5));
});

test("named days are waited for, and the same day next week once this week's time has passed", () => {
  const saturday = { kind: "at", weekdays: [6], minute: 20 * 60 } as const;
  expect(new Date(utc(30, 12)).getUTCDay()).toBe(5);
  expect(nextAt(saturday, utc(30, 12), "UTC")).toBe(utc(31, 20));
  expect(nextAt(saturday, utc(31, 19, 59), "UTC")).toBe(utc(31, 20));
  expect(nextAt(saturday, utc(31, 20), "UTC")).toBe(Date.UTC(2026, 10, 7, 20));
  expect(nextAt({ kind: "at", weekdays: [1, 4], minute: 9 * 60 + 30 }, utc(30, 12), "UTC")).toBe(Date.UTC(2026, 10, 2, 9, 30));
  expect(nextAt({ kind: "at", weekdays: [1, 4], minute: 9 * 60 + 30 }, Date.UTC(2026, 10, 2, 9, 30), "UTC")).toBe(Date.UTC(2026, 10, 5, 9, 30));
  expect(nextAt({ kind: "at", weekdays: [0], minute: 0 }, utc(30, 12), "UTC")).toBe(Date.UTC(2026, 10, 1, 0));
  expect(nextAt({ kind: "at", weekdays: [5], minute: 6 * 60 }, utc(30, 12), "UTC")).toBe(Date.UTC(2026, 10, 6, 6));
  for (const [weekday, day] of [[6, 31], [0, 32], [1, 33], [2, 34], [3, 35], [4, 36], [5, 37]] as const) {
    expect(nextAt({ kind: "at", weekdays: [weekday], minute: 13 * 60 }, utc(30, 13), "UTC"), `weekday ${String(weekday)}`).toBe(utc(day, 13));
  }
});

test("the time is the character's local one, and a time a clock change skips moves to the hour after", () => {
  const morning = { kind: "at", weekdays: WEEK, minute: 9 * 60 } as const;
  expect(nextAt(morning, utc(30, 12), "Australia/Sydney")).toBe(utc(30, 22));
  expect(nextAt({ kind: "at", weekdays: [6], minute: 9 * 60 }, utc(30, 23), "Australia/Sydney")).toBe(Date.UTC(2026, 10, 6, 22));
  const skipped = { kind: "at", weekdays: WEEK, minute: 2 * 60 + 30 } as const;
  expect(nextAt(skipped, Date.UTC(2026, 2, 8, 5), "America/New_York")).toBe(Date.UTC(2026, 2, 8, 7, 30));
});

test("a schedule's next time counts from when it last ran", () => {
  expect(scheduledAt({ kind: "every", everyMs: 90 * MINUTE }, utc(30, 12), "UTC")).toBe(utc(30, 13, 30));
  expect(scheduledAt({ kind: "at", weekdays: [6], minute: 20 * 60 }, utc(30, 12), "UTC")).toBe(utc(31, 20));
  expect(scheduledAt({ kind: "at", weekdays: WEEK, minute: 9 * 60 }, utc(30, 12), "Australia/Sydney")).toBe(utc(30, 22));
});

test("a schedule is cooling down until its cooldown has passed since it last ran, and keeps to its hours in the local zone", () => {
  expect(coolingDown(HOUR, undefined, utc(30, 12))).toBe(false);
  expect(coolingDown(HOUR, utc(30, 12), utc(30, 13) - 1)).toBe(true);
  expect(coolingDown(HOUR, utc(30, 12), utc(30, 13))).toBe(false);
  expect(coolingDown(0, utc(30, 12), utc(30, 12))).toBe(false);

  const daytime = { startMinute: 8 * 60, endMinute: 23 * 60 };
  expect(inItsHours(undefined, utc(30, 3), "UTC")).toBe(true);
  expect(inItsHours(daytime, utc(30, 8), "UTC")).toBe(true);
  expect(inItsHours(daytime, utc(30, 8) - 1, "UTC")).toBe(false);
  expect(inItsHours(daytime, utc(30, 22, 59), "UTC")).toBe(true);
  expect(inItsHours(daytime, utc(30, 23), "UTC")).toBe(false);
  expect(inItsHours(daytime, utc(30, 12), "Australia/Sydney")).toBe(false);
  expect(inItsHours(daytime, utc(30, 22), "Australia/Sydney")).toBe(true);
  expect(inItsHours({ startMinute: 10 * 60, endMinute: 3 * 60 }, utc(30, 2, 59), "UTC")).toBe(true);
  expect(inItsHours({ startMinute: 10 * 60, endMinute: 3 * 60 }, utc(30, 3), "UTC")).toBe(false);
});

test("[wakes] holds every setting of a character's schedules and wakes, the switch and the folders among them, and [heartbeat] is no section any more", async () => {
  const root = await mkdtemp(testTmp("shore-wakes-config-"));
  const read = (): unknown[] => {
    const { app } = loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: () => {} });
    const { wakes } = app;
    return [
      wakes.enabled, Number(wakes.wake_cooldown.asSecs()), Number(wakes.check_time_limit.asSecs()), Number(wakes.max_wake_limit.asSecs()),
      wakes.max_wrap_up_rounds, wakes.max_idle_wakes, Number(wakes.idle_timeout.asSecs()), wakes.off, wakes.model, wakes.folders,
    ];
  };
  await writeFile(join(root, "config.toml"), '[chat]\ndisplay_name = "eve"\n');
  expect(read()).toEqual([false, 3600, 60, 7200, 3, 3, 172_800, [], undefined, []]);

  await writeFile(join(root, "config.toml"), [
    "[wakes]", "enabled = true", 'wake_cooldown = "2h"', 'check_time_limit = "10s"', 'max_wake_limit = "4h"', "max_wrap_up_rounds = 5",
    "max_idle_wakes = 256", 'idle_timeout = "10d"', 'off = ["tide-table", "heartbeat"]', 'model = "anthropic:claude-haiku-5-5"', 'folders = ["/srv/notes", "~/boat"]', "",
  ].join("\n"));
  expect(read()).toEqual([true, 7200, 10, 14_400, 5, 256, 864_000, ["tide-table", "heartbeat"], "anthropic:claude-haiku-5-5", ["/srv/notes", "~/boat"]]);

  await writeFile(join(root, "config.toml"), "[wakes]\nenabled = false\n");
  expect(read()[0]).toBe(false);

  await writeFile(join(root, "config.toml"), "[triggers]\nenabled = true\n");
  expect(read).toThrow("unknown field `triggers`, expected one of ");

  await writeFile(join(root, "config.toml"), "[chat]\ntriggers = true\n");
  expect(read).toThrow("unknown field `chat.triggers`");

  await writeFile(join(root, "config.toml"), "[heartbeat]\nenabled = true\n");
  expect(read).toThrow("unknown field `heartbeat`, expected one of ");

  await writeFile(join(root, "config.toml"), '[wakes]\ndefault_interval = "1h"\n');
  expect(read).toThrow("unknown field `wakes.default_interval`");

  await writeFile(join(root, "config.toml"), "[wakes]\nfolders = \"/srv/notes\"\n");
  expect(read).toThrow("wakes.folders: invalid type: string \"/srv/notes\", expected list of string");

  await writeFile(join(root, "config.toml"), '[[budgets]]\nname = "beats"\nperiod = "month"\ncost_usd = 1\nlimit_action = "pause_heartbeat"\n');
  expect(read).toThrow("budgets[0].limit_action must be warn, block, pause_background, pause_wakes");

  await writeFile(join(root, "config.toml"), '[wakes]\ncheck_time_limit = "0s"\n');
  expect(read).toThrow("wakes.check_time_limit must be greater than zero");
  await writeFile(join(root, "config.toml"), '[wakes]\ncheck_time_limit = "1ms"\n');
  expect(read()[2]).toBe(0);
});

test("a model set for wakes that Shore can't place is warned about under that setting's name", async () => {
  const root = await mkdtemp(testTmp("shore-wakes-model-"));
  const warned: unknown[][] = [];
  await writeFile(join(root, "config.toml"), '[wakes]\nmodel = "nowhere"\n');
  loadConfig(join(root, "config.toml"), { env: { SHORE_CONFIG_DIR: root }, onWarn: (message, fields) => { warned.push([message.split(" was not found")[0], fields]); } });
  expect(warned).toContainEqual(['configured default model "nowhere"', [["field", "wakes.model"], ["name", "nowhere"]]]);
});

test("each [wakes] setting is described in the config schema, and the switch says what else waits on it", () => {
  const schema = configSchema({ instancesAt: () => [] });
  const described = schema.filter((entry) => entry.key.startsWith("wakes.")).map((entry) => [entry.key, (entry.description ?? "").split(" ").slice(0, 4).join(" ")]);
  expect(described).toEqual([
    ["wakes.check_time_limit", "Longest a schedule's check,"],
    ["wakes.enabled", "Give the character time"],
    ["wakes.folders", "Folders outside the character's"],
    ["wakes.idle_timeout", "Time since the user's"],
    ["wakes.max_idle_wakes", "Wakes in a row"],
    ["wakes.max_wake_limit", "Longest a wake may"],
    ["wakes.max_wrap_up_rounds", "Rounds of tool use"],
    ["wakes.model", "Model wakes run on,"],
    ["wakes.off", "Names of schedules that"],
    ["wakes.wake_cooldown", "Least time between two"],
  ]);
  const about = (key: string): string => schema.find((entry) => entry.key === key)?.description ?? "";
  expect(about("wakes.enabled")).toContain("its schedules, markdown files with a `scheduled` section in its workspace");
  expect(about("wakes.enabled")).toContain("needs it to have the bash tool");
  expect(about("wakes.folders")).toBe("Folders outside the character's workspace that Shore also looks in for markdown files with a `scheduled` section.");
  expect(about("compaction.enabled")).toBe("Enable this feature or select the names granted access.");
  expect(schema.filter((entry) => ["heartbeat", "triggers"].includes(entry.key.split(".")[0] ?? ""))).toEqual([]);
  expect(schema.map((entry) => entry.description ?? "").filter((text) => /heartbeat|TRIGGERS\.toml/i.test(text))).toEqual([]);
});

async function shown(settings: readonly string[], status: Partial<Omit<TriggerView, "trigger">> = {}, text = "r"): Promise<string> {
  const { triggers, problems } = schedules({ "t.md": file(settings, text) });
  const trigger = triggers[0];
  if (trigger === undefined) throw new Error(problems.join("; "));
  const view: TriggersView = { enabled: true, problems: [], triggers: [{ trigger, off: false, problem: undefined, fired: 0, lastFiredAt: undefined, checkedAt: undefined, nextAt: undefined, ...status }], asked: [] };
  return (await handleListTriggers(new Texts(), Promise.resolve(view), "eve", "UTC")).split("\n\n").slice(1).join("\n\n");
}

test("the list says when each schedule runs, what it does, the file it is in, and what limits it", async () => {
  expect(await shown(["every: 90m"], {}, "Trim the lamp.")).toBe("t: every 90m, wakes you, in `t.md`, at most every 1h\n  hasn't run yet");
  expect(await shown(["every: 2d", "check: tide.sh", "wake: false"], {}, "")).toBe("t: every 2d, runs `tide.sh`, never wakes you, in `t.md`\n  hasn't run yet · its check hasn't run yet");
  expect(await shown(["every: 30m", "check: mail.sh"], {}, "")).toBe("t: every 30m, if `mail.sh` prints, wakes you, in `t.md`, at most every 1h\n  hasn't run yet · its check hasn't run yet");
  expect(await shown(["at: 20:00", "cooldown: 30m"], {}, "Supper.")).toBe("t: every day at 20:00, wakes you, in `t.md`, at most every 30m\n  hasn't run yet");
  expect(await shown(["at: Sat, Mon 9:05", "between: 08:00-23:30"])).toBe("t: Mon, Sat at 09:05, wakes you, in `t.md`, only 08:00-23:30, at most every 1h\n  hasn't run yet");
  expect(await shown(["at: sun 0:00", "check: tide.sh", "wake: false", "between: 22:00-03:07"])).toBe("t: Sun at 00:00, runs `tide.sh`, never wakes you, in `t.md`, only 22:00-03:07\n  hasn't run yet · its check hasn't run yet");
});

test("the list says when each schedule is next due, how often it has run, and whether it is off", async () => {
  const settings = ["every: 1h", "cooldown: 0m"];
  const at = Date.UTC(2026, 9, 30, 13);
  expect(await shown(settings, { nextAt: at })).toBe("t: every 1h, wakes you, in `t.md`\n  next Friday 2026-10-30 · 1:00 PM · hasn't run yet");
  expect(await shown(settings, { fired: 1, lastFiredAt: at })).toBe("t: every 1h, wakes you, in `t.md`\n  ran 1 time, last Friday 2026-10-30 · 1:00 PM");
  expect(await shown(settings, { fired: 2, lastFiredAt: at, nextAt: at + HOUR, off: true, problem: "it exited with status 2", checkedAt: at })).toBe(
    "t: every 1h, wakes you, in `t.md`\n  next Friday 2026-10-30 · 2:00 PM · ran 2 times, last Friday 2026-10-30 · 1:00 PM · switched off by eve",
  );
});

test("the list says of a check when it last ran and whether it printed nothing or failed, so a quiet check can be told from one that isn't running", async () => {
  const settings = ["every: 1h", "check: tide.sh", "wake: false"];
  const head = "t: every 1h, runs `tide.sh`, never wakes you, in `t.md`\n  ";
  const at = Date.UTC(2026, 9, 30, 13);
  expect(await shown(settings)).toBe(`${head}hasn't run yet · its check hasn't run yet`);
  expect(await shown(settings, { checkedAt: at })).toBe(`${head}hasn't run yet · last checked Friday 2026-10-30 · 1:00 PM, printed nothing`);
  expect(await shown(settings, { fired: 1, lastFiredAt: at, checkedAt: at })).toBe(`${head}ran 1 time, last Friday 2026-10-30 · 1:00 PM`);
  expect(await shown(settings, { fired: 1, lastFiredAt: at, checkedAt: at + HOUR })).toBe(`${head}ran 1 time, last Friday 2026-10-30 · 1:00 PM · last checked Friday 2026-10-30 · 2:00 PM, printed nothing`);
  expect(await shown(settings, { problem: "it exited with status 2: no tide", checkedAt: at })).toBe(`${head}hasn't run yet · its check failed when last tried, Friday 2026-10-30 · 1:00 PM: it exited with status 2: no tide`);
  expect(await shown(settings, { problem: "it exited with status 2: no tide" })).toBe(`${head}hasn't run yet · its check is failing: it exited with status 2: no tide`);
});

test("the list covers every schedule and those that aren't running, and says so when there are none or the character's wakes are off", async () => {
  const parsed = schedules({
    "show.md": file(["at: Sat 20:00"], "The show."),
    "notes/recap.md": file(["every: 1d", "check: recap.sh", "wake: false"], ""),
    "lamp.md": file(["between: 08:00-20:00"], "Trim the lamp."),
  });
  const view: TriggersView = { enabled: true, problems: parsed.problems, triggers: parsed.triggers.map((trigger) => ({ trigger, off: false, problem: undefined, fired: 0, lastFiredAt: undefined, checkedAt: undefined, nextAt: undefined })), asked: [] };
  expect(await handleListTriggers(new Texts(), Promise.resolve(view), "eve", "UTC")).toBe([
    HEADING,
    "recap: every 1d, runs `recap.sh`, never wakes you, in `notes/recap.md`\n  hasn't run yet · its check hasn't run yet",
    "show: Sat at 20:00, wakes you, in `show.md`, at most every 1h\n  hasn't run yet",
    "Not running:\n- `lamp.md`: It needs one of `every` and `at`, and not both.",
  ].join("\n\n"));
  expect(await handleListTriggers(new Texts(), Promise.resolve({ enabled: true, triggers: [], problems: [], asked: [] }), "eve", "UTC")).toBe(`${HEADING}\n\nYou have none yet, so no schedule wakes you.`);
  expect(await handleListTriggers(new Texts(), Promise.resolve({ enabled: false, triggers: [], problems: ["`lamp.md`: why"], asked: [] }), "eve", "UTC")).toBe(
    `${HEADING} eve has your wakes switched off, so none of them runs.\n\nNot running:\n- \`lamp.md\`: why`,
  );
  expect(String(await rejectionOf(handleListTriggers(new Texts(), undefined, "eve", "UTC")))).toContain("schedules are not available in this context");
});

test("the list ends with the wakes the character asked for that haven't started, each with when it starts", async () => {
  const at = Date.UTC(2026, 9, 30, 12);
  const asked = [
    { name: "", from: "main", reason: "Tell part two.", at, thread: "ring", startsAt: at + 5 * HOUR },
    { name: "", from: "ring", reason: "Water them.", at: at + 60_000, thread: "garden" },
  ];
  expect(await handleListTriggers(new Texts(), Promise.resolve({ enabled: true, triggers: [], problems: [], asked }), "eve", "UTC")).toBe([
    HEADING,
    "You have none yet, so no schedule wakes you.",
    "Wakes you asked for with `shore self wake` that haven't started:\n" +
      '"ring": asked for from "main" at Friday 2026-10-30 · 12:00 PM: Tell part two.\n  starts Friday 2026-10-30 · 5:00 PM\n' +
      '"garden": asked for from "ring" at Friday 2026-10-30 · 12:01 PM: Water them.\n  starts as soon as it can',
  ].join("\n\n"));
});

test("the list says which thread a schedule's wake is for and for how long", async () => {
  expect(await shown(["at: Sat 20:00", "thread: ring", "limit: 2h"], {}, "The show.")).toBe('t: Sat at 20:00, wakes you in "ring", in `t.md`, for up to 2h, at most every 1h\n  hasn\'t run yet');
  expect(await shown(["every: 1d", "thread: ring", "cooldown: 0s"])).toBe('t: every 1d, wakes you in "ring", in `t.md`\n  hasn\'t run yet');
  expect(await shown(["every: 1d", "limit: 45m", "cooldown: 0s"])).toBe("t: every 1d, wakes you, in `t.md`, for up to 45m\n  hasn't run yet");
});
