import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { AutonomyService } from "../src/autonomy/service.ts";
import { errorLog, status, untilSecs, type StatusContext } from "../src/commands/status.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { changeReminders, withNewReminder } from "../src/engine/reminders.ts";
import { queueDeferredEdit } from "../src/memory/deferred_edits.ts";
import { testTmp } from "./support/tmp.ts";

const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;

async function context(known: boolean, mcpServers?: StatusContext["mcpServers"]): Promise<StatusContext> {
  const root = await mkdtemp(testTmp("shore-status-"));
  const autonomy = {
    activityStats: () => known
      ? { stats: { hourHistogram: Array.from({ length: 24 }, () => 0), hourClassifications: [], hasSufficientHeatmap: false, engagementScore: 0.5, sessionsPerDay: 1 }, messageCount: 3 }
      : undefined,
    keepaliveHalts: () => [],
  } as unknown as AutonomyService;
  const dirs = { config: join(root, "config"), data: join(root, "data"), cache: join(root, "cache"), runtime: join(root, "runtime") };
  return {
    characterName: "ada", turnCount: 2, activeModel: "anthropic:fixture", dataDir: dirs.data,
    config: { app: { defaults: { model: undefined } }, dirs },
    conversationTokens: { input: 10, output: 5, cache_read: 0, cache_write: 0 },
    autonomy, diagnostics: new Diagnostics(), now: () => NOW, localNow: () => NOW,
    ...(mcpServers === undefined ? {} : { mcpServers }),
  };
}

test("status leaves out what it doesn't know: no activity, no MCP servers, no reminders", async () => {
  const report = await status(await context(false));
  expect([report.activity, report.reminders, "mcp" in report, report.sections.includes("mcp")]).toEqual([null, [], false, false]);
});

test("status reports the activity and the MCP servers it has", async () => {
  const report = await status(await context(true, []));
  expect(report.activity).toMatchObject({ message_count: 3, engagement_score: 0.5, sessions_per_day: 1 });
  expect(report.mcp).toEqual({ configured: 0, connected: 0, unavailable: 0, servers: [] });
  expect(report.sections).toEqual(["tokens", "reminders", "activity", "history_index", "mcp"]);
});

test("status says in which hours the user writes, which of them are the busiest and the quietest, and whether there are enough messages to tell", async () => {
  const at = <T>(rest: T, hours: Record<number, T>): T[] => Array.from({ length: 24 }, (_unused, hour) => hours[hour] ?? rest);
  const after = async (days: number) => {
    const ctx = await context(true);
    const autonomy = new AutonomyService({ ringReminders: async () => {} }, () => NOW);
    await autonomy.register({ character: "ada", data_dir: join(ctx.dataDir, "ada") });
    const midnight = NOW - 12 * HOUR;
    autonomy.backfillActivity("ada", Array.from({ length: days }, (_unused, day) => [8, 8, 8, 8, 13, 13, 21].map((hour, turn) => midnight + (hour - 24 * (day + 1)) * HOUR + turn * 60_000)).flat());
    return (await status({ ...ctx, autonomy })).activity;
  };
  expect(await after(7)).toMatchObject({
    message_count: 49, has_sufficient_heatmap: true,
    hour_histogram: at(0, { 8: 4 / 7, 13: 2 / 7, 21: 1 / 7 }), hour_classifications: at("trough", { 8: "peak", 13: "normal" }),
  });
  expect(await after(1)).toMatchObject({ message_count: 7, has_sufficient_heatmap: false });
});

test("status lists the character's reminders soonest first", async () => {
  const ctx = await context(true);
  for (const [at, note] of [[NOW + 2 * HOUR, "later"], [NOW + HOUR, "sooner"]] as const) {
    await changeReminders(ctx.dataDir, "ada", (index) => ({ index: withNewReminder(index, { at, note, by: "character" }, NOW).index, value: undefined }));
  }
  expect((await status(ctx)).reminders?.map((reminder) => [reminder.id, reminder.note])).toEqual([[2, "sooner"], [1, "later"]]);
});

test("status says for which model Shore stopped keeping the cache warm and why, which edited prompt files wait, and why the chat log index takes in no messages and when it tries again", async () => {
  const ctx = await context(true);
  for (const file of ["SOUL.md", "notes.md"]) await queueDeferredEdit(join(ctx.dataDir, "ada"), file);
  ctx.autonomy.keepaliveHalts = (character) => [{ character, model: "anthropic:fixture", reason: "3 pings in a row missed the cache", at: NOW }];
  ctx.historyIndex = { progressFor: (character) => ({ character, conversationDir: join(ctx.dataDir, character), dbPath: join(ctx.dataDir, "shore.db"), indexPath: join(ctx.dataDir, "index.db"), failures: 2, lastError: "disk full", retryAt: NOW + 60_000 }), now: () => NOW };
  expect(await status(ctx)).toMatchObject({
    keepalive_halts: [{ character: "ada", model: "anthropic:fixture", reason: "3 pings in a row missed the cache", at: "2026-11-18T12:00:00+00:00" }],
    pending_deferred_edit_count: 2, pending_deferred_edits: ["SOUL.md", "notes.md"],
    history_index: { background: { failures: 2, last_error: "disk full", retry_in_secs: 60 } },
  });
});

test("untilSecs counts whole seconds either way", () => {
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
