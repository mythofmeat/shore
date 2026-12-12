import type { AskedWake } from "../src/autonomy/asked_list.ts";
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import type { AutonomyService } from "../src/autonomy/service.ts";
import { readScheduleFile } from "../src/autonomy/schedule_file.ts";
import { settle } from "../src/autonomy/schedule_scan.ts";
import { schedulesOf, type TriggersView, type TriggerView } from "../src/autonomy/trigger_loop.ts";
import { errorLog, setActive, setDormant, status, untilSecs, wakeLog, wakeNow, type StatusContext } from "../src/commands/status.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { testTmp } from "./support/tmp.ts";
import { Texts } from "../src/texts/texts.ts";

const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;

async function context(known: boolean, mcpServers?: StatusContext["mcpServers"], state = "Active", view?: TriggersView, lastUserAt?: number): Promise<StatusContext> {
  const root = await mkdtemp(testTmp("shore-status-"));
  const autonomy = {
    activityStats: () => known
      ? { stats: { hourHistogram: Array.from({ length: 24 }, () => 0), hourClassifications: [], hasSufficientHeatmap: false, engagementScore: 0.5, sessionsPerDay: 1 }, messageCount: 3 }
      : undefined,
    status: () => known
      ? { character: "ada", state, wakes_without_user: 1, max_idle_wakes: 10, max_silent_ms: 4 * 3_600_000, recent_events: [], ...(lastUserAt === undefined ? {} : { last_user_at: lastUserAt }) }
      : undefined,
    keepaliveHalts: () => [],
    triggers: async () => view,
    wakeNow: () => known ? false : undefined,
    forceDormancy: () => known,
    runnerFor: () => (known ? {} : undefined),
    log: (_character: string, limit: number) => Array.from({ length: limit }, (_, i) => ({ timestamp: `2026-11-18T1${String(i % 10)}:00:00Z`, kind: "tick_fired", detail: `wake ${String(i)}` })),
  } as unknown as AutonomyService;
  return {
    characterName: "ada", turnCount: 2, activeModel: "anthropic:fixture",
    config: { app: { defaults: { model: undefined } }, dirs: { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") } },
    conversationTokens: { input: 10, output: 5, cache_read: 0, cache_write: 0 },
    autonomy, diagnostics: new Diagnostics(), now: () => NOW, localNow: () => NOW,
    ...(mcpServers === undefined ? {} : { mcpServers }),
  };
}

test("status leaves out what it doesn't know: no wake runner yet, no activity, no MCP servers", async () => {
  const report = await status(await context(false));
  expect([report.autonomy, report.activity, "mcp" in report, report.sections.includes("mcp"), "triggers" in report, report.sections.includes("triggers")]).toEqual([null, null, false, false, false, false]);
});

test("status reports the wake runner, the activity and the MCP servers it has", async () => {
  const report = await status(await context(true, []));
  expect(report.autonomy).toMatchObject({ state: "Active", wakes_without_user: 1, dormant_after_wakes: 10 });
  expect(report.activity).toMatchObject({ message_count: 3, engagement_score: 0.5, sessions_per_day: 1 });
  expect(report.mcp).toEqual({ configured: 0, connected: 0, unavailable: 0, servers: [] });
  expect(report.sections).toContain("mcp");
});

test("a wake asked of a character with no wake runner yet is refused, and one asked of a character that has one is queued", async () => {
  const unknown = await context(false);
  expect(() => wakeNow(unknown)).toThrow("No autonomy state for character 'ada'");
  expect(wakeNow(await context(true))).toEqual({ status: "queued", character: "ada" });
});

function file(settings: readonly string[], text = ""): string {
  return ["---", "scheduled:", ...settings.map((line) => `  ${line}`), "---", text, ""].join("\n");
}

const FILES: Record<string, string> = {
  "tide.md": file(["every: 10m", "check: tide.sh", "wake: false"]),
  "lamp.md": file(["every: 1h"], "Trim the lamp."),
  "ferry.md": file(["every: 2h", "cooldown: 0m"], "Gone a while."),
  "bell.md": file(['at: "18:00"'], "Ring it."),
  "gong.md": file(['at: "18:00"'], "Strike it."),
  "late.md": file(['at: "Sat 20:00"'], "r"),
  "broken.md": file(["every: 1h"]),
  "quiet.md": file(["when: user_quiet", "after: 3h"], "Look in."),
  "status.md": file(["when: status_changed"], "See what changed."),
  "wick.md": file(["follows: lamp"], "Check the wick."),
};

function triggers(enabled = true): TriggersView {
  const texts = new Texts();
  const reads = Object.entries(FILES).map(([path, content]) => readScheduleFile(texts, path, content));
  const parsed = schedulesOf(texts, { ...settle(texts, reads, {}), folders: [], looked: reads.length, unread: [] }, { checks: true, wakeCooldownMs: HOUR });
  const next: Record<string, Partial<TriggerView>> = {
    tide: { nextAt: NOW + 10 * 60_000 },
    lamp: { nextAt: NOW + HOUR, fired: 2, lastFiredAt: NOW - HOUR },
    ferry: {},
    bell: { nextAt: NOW + 6 * HOUR },
    gong: { nextAt: NOW + 6 * HOUR },
    late: { nextAt: NOW + 30 * HOUR },
  };
  return {
    enabled,
    problems: parsed.problems,
    triggers: parsed.triggers.map((trigger) => ({
      trigger, off: false, problem: undefined, fired: 0, lastFiredAt: undefined, checkedAt: undefined, nextAt: undefined, ...next[trigger.name],
    })),
    asked: [],
  };
}

test("status lists the character's schedules as the user reads them, and names the soonest due that wakes it", async () => {
  const report = await status(await context(true, undefined, "Active", triggers()));
  expect(report.triggers).toEqual({
    enabled: true,
    next_wake: { trigger: "lamp", at: "2026-11-18T13:00:00+00:00" },
    triggers: [
      { name: "bell", does: 'every day at 18:00, wakes ada in the scheduled conversation "bell", in `bell.md`, at most every 1h', status: "next Wednesday 2026-11-18 · 6:00 PM · hasn't run yet" },
      { name: "ferry", does: 'every 2h, wakes ada in the scheduled conversation "ferry", in `ferry.md`', status: "hasn't run yet" },
      { name: "gong", does: 'every day at 18:00, wakes ada in the scheduled conversation "gong", in `gong.md`, at most every 1h', status: "next Wednesday 2026-11-18 · 6:00 PM · hasn't run yet" },
      { name: "lamp", does: 'every 1h, wakes ada in the scheduled conversation "lamp", in `lamp.md`, at most every 1h', status: "next Wednesday 2026-11-18 · 1:00 PM · ran 2 times, last Wednesday 2026-11-18 · 11:00 AM" },
      { name: "late", does: 'Sat at 20:00, wakes ada in the scheduled conversation "late", in `late.md`, at most every 1h', status: "next Thursday 2026-11-19 · 6:00 PM · hasn't run yet" },
      { name: "quiet", does: 'after 3h with no message from you, wakes ada in the scheduled conversation "quiet", in `quiet.md`, at most every 1h', status: "hasn't run yet" },
      { name: "status", does: 'when a status is turned on or off, wakes ada in the scheduled conversation "status", in `status.md`, at most every 1h', status: "hasn't run yet" },
      { name: "tide", does: "every 10m, runs `tide.sh`, never wakes ada, in `tide.md`", status: "next Wednesday 2026-11-18 · 12:10 PM · hasn't run yet · its check hasn't run yet" },
      { name: "wick", does: 'each time "lamp" has run, wakes ada in the scheduled conversation "wick", in `wick.md`, at most every 1h', status: "hasn't run yet" },
    ],
    not_running: ["`broken.md`: It has nothing to tell a wake. Write text under the frontmatter, or give it a `check`."],
    asked: [],
  });
  expect(report.sections).toContain("triggers");

  const later = triggers();
  later.triggers = later.triggers.filter((each) => !["tide", "lamp"].includes(each.trigger.name));
  expect((await status(await context(true, undefined, "Active", later))).triggers?.next_wake).toEqual({ trigger: "bell", at: "2026-11-18T18:00:00+00:00" });
});

test("status says how a schedule's check stands: failing, with when it was last tried if it has been, quiet since it last went off, or nothing more when its last check set it off", async () => {
  const tide = async (over: Partial<TriggerView>): Promise<string | undefined> => {
    const view = triggers();
    view.triggers = view.triggers.map((each) => each.trigger.name === "tide" ? { ...each, nextAt: undefined, ...over } : each);
    return (await status(await context(true, undefined, "Active", view))).triggers?.triggers.find((each) => each.name === "tide")?.status;
  };
  const ran = { fired: 1, lastFiredAt: NOW - HOUR };
  expect(await tide({ problem: "it exited with status 2", checkedAt: NOW - HOUR / 6 })).toBe("hasn't run yet · its check failed when last tried, Wednesday 2026-11-18 · 11:50 AM: it exited with status 2");
  expect(await tide({ problem: "it exited with status 2" })).toBe("hasn't run yet · its check is failing: it exited with status 2");
  expect(await tide({ ...ran, checkedAt: NOW - HOUR / 6 })).toBe("ran 1 time, last Wednesday 2026-11-18 · 11:00 AM · last checked Wednesday 2026-11-18 · 11:50 AM, printed nothing");
  expect(await tide({ ...ran, checkedAt: NOW - HOUR })).toBe("ran 1 time, last Wednesday 2026-11-18 · 11:00 AM");
});

test("status lists the wakes the character asked for that haven't started, and names one as next when it starts before any schedule", async () => {
  const asked = (number: number, from: string, text: string, askedAt: number, thread: string, at?: number): AskedWake => ({ number, text, thread, from, at, askedAt, fromWake: false, limitMs: 30 * 60_000 });
  const ring = asked(1, "main", "Tell part two.", NOW - HOUR, "ring", NOW + 30 * 60_000);
  const garden = asked(2, "ring", "Water them.", NOW - 60_000, "garden");
  const later = asked(3, "main", "Later.", NOW - HOUR, "shed", NOW + 2 * HOUR);
  const report = async (waiting: TriggersView["asked"], state = "Active") => (await status(await context(true, undefined, state, { ...triggers(), asked: waiting }))).triggers;

  expect((await report([ring]))?.next_wake).toStrictEqual({ trigger: "", thread: "ring", at: "2026-11-18T12:30:00+00:00" });
  expect((await report([later]))?.next_wake).toStrictEqual({ trigger: "lamp", at: "2026-11-18T13:00:00+00:00" });
  const both = await report([ring, garden]);
  expect(both?.next_wake).toStrictEqual({ trigger: "", thread: "garden", at: "2026-11-18T11:59:00+00:00" });
  expect(both?.asked).toEqual([
    { thread: "ring", does: 'asked for from "main" at Wednesday 2026-11-18 · 11:00 AM: Tell part two.', status: "starts Wednesday 2026-11-18 · 12:30 PM" },
    { thread: "garden", does: 'asked for from "ring" at Wednesday 2026-11-18 · 11:59 AM: Water them.', status: "starts as soon as it can" },
  ]);
  const dormant = await report([ring], "Dormant");
  expect([dormant?.next_wake, dormant?.asked.map((each) => each.thread)]).toEqual([undefined, ["ring"]]);
});

test("status names no schedule as next while wakes are switched off, or the character is dormant or hasn't started, and still lists them", async () => {
  const off = await status(await context(true, undefined, "Active", triggers(false)));
  const dormant = await status(await context(true, undefined, "Dormant", triggers()));
  const unstarted = await status(await context(false, undefined, "Active", triggers()));
  expect([off, dormant, unstarted].map((report) => [report.triggers?.enabled, report.triggers?.next_wake, report.triggers?.triggers.length])).toEqual([
    [false, undefined, 9], [true, undefined, 9], [true, undefined, 9],
  ]);
});

test("status counts the time since the user last wrote and how long quiet lasts before dormancy, in whole seconds", async () => {
  const autonomy = async (lastUserAt: number) => (await status(await context(true, undefined, "Active", undefined, lastUserAt))).autonomy;
  expect(await autonomy(NOW - 120_000)).toMatchObject({ last_user_at: "2026-11-18T11:58:00+00:00", seconds_since_user: 120, dormant_after_idle_time_secs: 14_400 });
  expect(await autonomy(NOW - 999)).toMatchObject({ seconds_since_user: 0 });
  expect(await autonomy(NOW + 5000)).toMatchObject({ seconds_since_user: 0 });
  expect([untilSecs(NOW + 120_000, NOW), untilSecs(NOW + 120_999, NOW), untilSecs(NOW - 120_000, NOW)]).toEqual([120, 120, -120]);
});

test("status counts the MCP servers that are connected and those that aren't, and says when each will be tried again", async () => {
  const servers = [
    { name: "files", transport: "stdio", state: "connected", connected_tools: 3, last_error: null, next_retry_at: null },
    { name: "web", transport: "http", state: "retrying", connected_tools: 0, last_error: "refused", next_retry_at: NOW + 60_000 },
    { name: "mail", transport: null, state: "invalid", connected_tools: 0, last_error: "no command", next_retry_at: null },
  ] as const satisfies StatusContext["mcpServers"];
  expect((await status(await context(true, servers))).mcp).toEqual({
    configured: 3, connected: 1, unavailable: 2,
    servers: [
      { ...servers[0], next_retry_at: null },
      { ...servers[1], next_retry_at: "2026-11-18T12:01:00+00:00" },
      { ...servers[2], next_retry_at: null },
    ],
  });
});

test("the error log keeps to the count asked for, zero for none, and the last twenty when the count is missing or not a whole number at least zero", async () => {
  const ctx = await context(true);
  for (let i = 0; i < 25; i += 1) ctx.diagnostics.errors.push({ timestamp: `t${String(i)}`, error_type: "boom", message: `error ${String(i)}`, context: "test" });
  const shown = (count?: number) => errorLog(ctx, count === undefined ? {} : { count }).errors.recent.map((entry) => entry.message);
  expect(shown(2)).toEqual(["error 23", "error 24"]);
  expect(shown(0)).toEqual([]);
  for (const count of [undefined, -1, 2.5]) expect(shown(count)).toHaveLength(20);
  expect(errorLog(ctx, {}).errors.count).toBe(25);
});

test("the wake log comes from the character's running wakes when it has them, keeping to the count asked for", async () => {
  const running = await wakeLog(await context(true), { count: 2 });
  expect(running.events).toEqual([{ timestamp: "2026-11-18T10:00:00Z", kind: "tick_fired", detail: "wake 0" }, { timestamp: "2026-11-18T11:00:00Z", kind: "tick_fired", detail: "wake 1" }]);
  expect((await wakeLog(await context(false), { count: 2 })).events).toEqual([]);
});

test("a character with no wake runner yet can't be made dormant or awake, and one that has one can", async () => {
  const known = await context(true);
  expect([setDormant(known), setActive(known)]).toEqual([{ status: "dormant", character: "ada" }, { status: "active", character: "ada" }]);
  const unknown = await context(false);
  expect(() => setDormant(unknown)).toThrow("No autonomy state for character 'ada'");
  expect(() => setActive(unknown)).toThrow("No autonomy state for character 'ada'");
});
