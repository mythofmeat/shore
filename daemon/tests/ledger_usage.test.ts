import type { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";

import type { UsageConfig } from "../src/ledger/budget.ts";
import { configureClaudePlanLimits, refreshClaudePlanLimits, type ClaudePlanCheck } from "../src/ledger/plan_limits.ts";
import { closeLedgers, ledgerFor } from "../src/ledger/record.ts";
import { configureAgyAccount } from "../src/llm/agy_account.ts";
import { backfillLedgerCosts, parseLastPeriod, usageReport, UsageArgumentError } from "../src/ledger/usage.ts";
import { shoreLog } from "../src/log.ts";
import type { UsageResult } from "../src/protocol/operations.ts";
import { required } from "../src/util/required.ts";
import { freshLedger, type LedgerFixture } from "./support/ledger_fixture.ts";
import { outcomeOf, rejectionOf } from "./support/outcome.ts";
import { testTmp } from "./support/tmp.ts";

const NOON = Date.parse("2026-03-18T12:00:00Z");
const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
const UTC: UsageConfig = { timezone: "utc" };
const NEW_YORK = { localZone: "America/New_York" };

const fixtures: LedgerFixture[] = [];
const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  configureClaudePlanLimits();
  closeLedgers();
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

interface Call {
  at: number;
  character?: string;
  provider?: string;
  key?: string;
  model?: string;
  type?: string;
  input?: number;
  output?: number;
  read?: number;
  write?: number;
  ttl?: string | null;
  finish?: string;
  state?: string | null;
  anomaly?: string | null;
  source?: string | null;
  cost?: number | null;
}

interface Attempt {
  status: string;
  cost: number;
}

function ledgerWith(calls: Call[] = [], attempts: Attempt[] = []): { path: string; db: Database } {
  const fixture = freshLedger();
  fixtures.push(fixture);
  const db = required(ledgerFor(fixture.path)).database;
  const insert = db.query(
    `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled,
       cache_state, cache_anomaly, cost_source, total_cost, cache_ttl)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 100, 10, ?11, 0, ?12, ?13, ?14, ?15, ?16)`,
  );
  for (const c of calls) {
    insert.run(
      new Date(c.at).toISOString(), c.character ?? "ada", c.provider ?? "deepseek", c.key ?? "default", c.model ?? "deepseek-chat", c.type ?? "message",
      c.input ?? 1000, c.output ?? 100, c.read ?? 0, c.write ?? 0, c.finish ?? "end_turn", c.state ?? null, c.anomaly ?? null,
      c.source === undefined ? "pricing_catalog" : c.source, c.cost === undefined ? 1 : c.cost, c.ttl === undefined ? "1h" : c.ttl,
    );
  }
  const attempt = db.query(
    `INSERT INTO call_attempts (id, started_at, status, character, provider, api_key_name, model, call_type, estimated_cost)
     VALUES (?1, ?2, ?3, 'ada', 'deepseek', 'default', 'deepseek-chat', 'message', ?4)`,
  );
  attempts.forEach((a, i) => attempt.run(`attempt-${String(i)}`, new Date(NOON).toISOString(), a.status, a.cost));
  return { path: fixture.path, db };
}

function report(path: string, args: Record<string, unknown> = {}, usage: UsageConfig = UTC, now = NOON): Promise<UsageResult> {
  return usageReport({ ledger: path, args, usage }, { now, ...NEW_YORK });
}

async function summaryOf(path: string, args: Record<string, unknown> = {}, usage: UsageConfig = UTC, now = NOON): Promise<Extract<UsageResult, { mode: "summary" }>> {
  const result = await report(path, args, usage, now);
  if (result.mode !== "summary") throw new Error(`expected a summary, got ${result.mode}`);
  return result;
}

const callsCounted = (result: { summary: Array<{ call_count: number }> }): number =>
  result.summary.reduce((sum, row) => sum + row.call_count, 0);

const WEEKLY: UsageConfig = { timezone: "utc", budgets: [{ name: "weekly", period: "week", cost_usd: 10 }] };

function silenced(level: "warn" | "error"): () => string[] {
  const spy = spyOn(shoreLog, level).mockImplementation(() => {});
  restores.push(() => spy.mockRestore());
  return () => spy.mock.calls.map((args: unknown[]) => String(args[0]));
}

function catalogCarries(...entries: unknown[]): string[] {
  const fetched: string[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
    fetched.push(input instanceof Request ? input.url : input.toString());
    return Response.json({ data: entries });
  }) as typeof fetch);
  restores.push(() => spy.mockRestore());
  return fetched;
}

test("a calendar period starts at midnight today, on Monday, or on the first of the month, in the usage timezone", () => {
  expect(parseLastPeriod("today", NOON, "utc")).toBe("2026-03-18T00:00:00+00:00");
  expect(parseLastPeriod("week", NOON, "utc")).toBe("2026-03-16T00:00:00+00:00");
  expect(parseLastPeriod("this_week", NOON, "utc")).toBe("2026-03-16T00:00:00+00:00");
  expect(parseLastPeriod("month", NOON, "utc")).toBe("2026-03-01T00:00:00+00:00");
  expect(parseLastPeriod("this_month", NOON, "utc")).toBe("2026-03-01T00:00:00+00:00");
  expect(parseLastPeriod("today", NOON, "local", NEW_YORK)).toBe("2026-03-18T04:00:00+00:00");
  expect(parseLastPeriod("week", NOON, "local", NEW_YORK)).toBe("2026-03-16T04:00:00+00:00");
  expect(parseLastPeriod("month", NOON, "local", NEW_YORK)).toBe("2026-03-01T05:00:00+00:00");
});

test("a count of hours, days, weeks or 30-day months reaches back that far from now", () => {
  expect(parseLastPeriod("4h", NOON, "utc")).toBe("2026-03-18T08:00:00+00:00");
  expect(parseLastPeriod("12h", NOON, "utc")).toBe("2026-03-18T00:00:00+00:00");
  expect(parseLastPeriod("7d", NOON, "utc")).toBe("2026-03-11T12:00:00+00:00");
  expect(parseLastPeriod("2w", NOON, "utc")).toBe("2026-03-04T12:00:00+00:00");
  expect(parseLastPeriod("1M", NOON, "utc")).toBe("2026-02-16T12:00:00+00:00");
  expect(parseLastPeriod("0d", NOON, "utc")).toBe("2026-03-18T12:00:00+00:00");
  expect(parseLastPeriod("+3h", NOON, "utc")).toBe("2026-03-18T09:00:00+00:00");
});

test("a bare unit, a count with a fraction or an exponent, a count too big to be exact, 'all' and an unknown word name no starting point", () => {
  for (const last of ["h", "1e3h", "1.5d", "4dh", "99999999999999999999h", "4x", "all", "fortnight"]) {
    expect(parseLastPeriod(last, NOON, "utc")).toBeUndefined();
  }
});

test("with no period asked and no budget, the summary covers today and names no start", async () => {
  const { path } = ledgerWith([{ at: NOON - HOUR }, { at: NOON - DAY }]);
  const summary = await summaryOf(path);
  expect(summary.period).toBe("today");
  expect("period_since" in summary).toBe(false);
  expect(callsCounted(summary)).toBe(1);
});

test("with no period asked, the summary and a grouping cover the narrowest budget's window and say when it began", async () => {
  const { path } = ledgerWith([{ at: NOON - HOUR }, { at: NOON - 2 * DAY }, { at: NOON - 3 * DAY }]);
  const summary = await summaryOf(path, {}, WEEKLY);
  expect(summary.period).toBe("budget");
  expect(summary.period_since).toBe("2026-03-16T00:00:00+00:00");
  expect(callsCounted(summary)).toBe(2);

  const grouped = await report(path, { group_by: "provider" }, WEEKLY);
  expect(grouped).toEqual({
    mode: "summary_by",
    dimension: "provider",
    period: "budget",
    period_since: "2026-03-16T00:00:00+00:00",
    summary: [{ group: "deepseek", call_count: 2, total_input: 2000, total_output: 200, total_cache_read: 0, total_cache_write: 0, total_cost: 2 }],
  });
});

test("a period asked for wins over the budget's window, and names no start of its own", async () => {
  const { path } = ledgerWith([{ at: NOON - HOUR }, { at: NOON - 5 * HOUR }, { at: NOON - 2 * DAY }]);
  const summary = await summaryOf(path, { last: "4h" }, WEEKLY);
  expect(summary.period).toBe("4h");
  expect("period_since" in summary).toBe(false);
  expect(callsCounted(summary)).toBe(1);

  const grouped = await report(path, { group_by: "provider", last: "all" });
  if (grouped.mode !== "summary_by") throw new Error(`expected a grouping, got ${grouped.mode}`);
  expect("period_since" in grouped).toBe(false);
  expect(callsCounted(grouped)).toBe(3);
});

test("'all' covers every call, and a period the ledger doesn't know is refused, naming the forms it takes", async () => {
  const { path } = ledgerWith([{ at: NOON - HOUR }, { at: NOON - 400 * DAY }]);
  expect(callsCounted(await summaryOf(path, { last: "all" }))).toBe(2);
  const refusal = await rejectionOf(report(path, { last: "fortnight" }));
  expect(refusal).toBeInstanceOf(UsageArgumentError);
  expect(refusal).toHaveProperty("message", "unknown usage period 'fortnight' (expected today, week, month, all, or a count like 4h, 7d, 2w, 1M)");
});

test("a report asked for a character, a provider, a key or a model, on any provider or on one, covers only those calls", async () => {
  const { path } = ledgerWith([
    { at: NOON, provider: "openrouter", key: "spare", model: "kimi-k3", cost: 1 },
    { at: NOON, provider: "openrouter", key: "spare", model: "kimi-k3", character: "bea", cost: 2 },
    { at: NOON, provider: "moonshot", key: "spare", model: "kimi-k3", cost: 4 },
    { at: NOON, provider: "openrouter", key: "main", model: "kimi-k3", cost: 8 },
    { at: NOON, provider: "openrouter", key: "spare", model: "glm-5", cost: 16 },
  ]);
  const spent = async (args: Record<string, unknown>) => (await summaryOf(path, args)).summary.reduce((sum, row) => sum + row.total_cost, 0);
  expect(await spent({})).toBe(31);
  expect(await spent({ character: "ada", provider: "openrouter", api_key: "spare" })).toBe(17);
  expect(await spent({ model: "kimi-k3" })).toBe(15);
  expect(await spent({ model: "openrouter:kimi-k3" })).toBe(11);
});

test("the summary has the calls, tokens and cost of each model used, the costliest first", async () => {
  const { path } = ledgerWith([
    { at: NOON, model: "cheap", input: 10, output: 1, cost: 0.25 },
    { at: NOON, model: "dear", input: 20, output: 2, read: 5, write: 3, cost: 4 },
    { at: NOON, model: "cheap", input: 30, output: 3, cost: 0.5 },
    { at: NOON, model: "middling", input: 40, output: 4, cost: 1 },
  ]);
  expect((await summaryOf(path)).summary).toEqual([
    { provider: "deepseek", model: "dear", call_count: 1, total_input: 20, total_output: 2, total_cache_read: 5, total_cache_write: 3, total_cost: 4 },
    { provider: "deepseek", model: "middling", call_count: 1, total_input: 40, total_output: 4, total_cache_read: 0, total_cache_write: 0, total_cost: 1 },
    { provider: "deepseek", model: "cheap", call_count: 2, total_input: 40, total_output: 4, total_cache_read: 0, total_cache_write: 0, total_cost: 0.75 },
  ]);
});

test.each<[string, [group: string, calls: number][]]>([
  ["model", [["openrouter kimi-k3", 2], ["openrouter glm-5", 1], ["moonshot kimi-k3", 2]]],
  ["provider", [["openrouter", 3], ["moonshot", 2]]],
  ["call_type", [["message", 2], ["tool_loop", 1], ["wake", 1], ["wake_tool_loop", 1]]],
  ["kind", [["message_no_tools", 1], ["message_with_tools", 2], ["wake", 2]]],
  ["api_key", [["openrouter main", 2], ["openrouter spare", 1], ["moonshot main", 2]]],
  ["cost_source", [["provider_reported", 2], ["pricing_catalog", 2], ["unknown", 1]]],
])("usage grouped by %s has a line for each", async (group_by, groups) => {
  const { path } = ledgerWith([
    { at: NOON, provider: "openrouter", key: "main", model: "kimi-k3", source: "provider_reported", cost: 8 },
    { at: NOON, provider: "openrouter", key: "spare", model: "glm-5", finish: "tool_use", source: "provider_reported", cost: 4 },
    { at: NOON, provider: "openrouter", key: "main", model: "kimi-k3", type: "tool_loop", cost: 2 },
    { at: NOON, provider: "moonshot", key: "main", model: "kimi-k3", type: "wake", finish: "tool_use", cost: 1 },
    { at: NOON, provider: "moonshot", key: "main", model: "kimi-k3", type: "wake_tool_loop", source: null, cost: 0.5 },
  ]);
  const grouped = await report(path, { group_by });
  expect(grouped.mode === "summary_by" ? grouped.summary.map((row) => [row.group, row.call_count]) : grouped).toEqual(groups);
});

test("a grouping by a dimension the ledger doesn't know is refused, naming the ones it does", async () => {
  const { path } = ledgerWith();
  const refusal = await rejectionOf(report(path, { group_by: "colour" }));
  expect(refusal).toBeInstanceOf(UsageArgumentError);
  expect(refusal).toHaveProperty("message", "unknown usage dimension 'colour' (expected one of model, provider, call_type, kind, api_key, cost_source, reminder)");
});

test("a ledger that can't be opened is named in the error", async () => {
  silenced("error");
  const path = join(testTmp("no-such-folder"), "missing", "ledger.db");
  expect(await outcomeOf(report(path))).toThrow(`cannot open ledger at ${path}`);
});

test("an export lists the period's calls as tab-separated rows, or as CSV with a field holding a comma or a quote quoted", async () => {
  const { path } = ledgerWith([{ at: NOON - HOUR, character: "Ada, \"the\" Countess" }, { at: NOON - DAY }]);
  const tsv = await report(path, { export_tsv: true });
  if (tsv.mode !== "tsv") throw new Error(`expected a TSV export, got ${tsv.mode}`);
  const tsvLines = tsv.data.split("\n");
  expect(tsvLines).toHaveLength(2);
  expect(tsvLines[1]?.split("\t").slice(0, 3)).toEqual(["2026-03-18T11:00:00.000Z", "Ada, \"the\" Countess", "deepseek"]);

  const csv = await report(path, { export_csv: true });
  if (csv.mode !== "csv") throw new Error(`expected a CSV export, got ${csv.mode}`);
  const csvLines = csv.data.split("\n");
  expect(csvLines[0]).toBe(tsvLines[0]?.replaceAll("\t", ","));
  expect(csvLines[1]?.startsWith("2026-03-18T11:00:00.000Z,\"Ada, \"\"the\"\" Countess\",deepseek,default,deepseek-chat,message,1000,100,")).toBe(true);
});

test("anomalies reach back a week when no period is asked, whatever the budgets, and otherwise cover the period asked, today too, and the report says which", async () => {
  const { path } = ledgerWith([
    { at: NOON - 10 * DAY, anomaly: "unexpected_write", write: 500 },
    { at: NOON - 3 * DAY, character: "nova", model: "deepseek-reasoner", type: "wake", anomaly: "prefix_changed", read: 20, write: 900 },
    { at: NOON - HOUR, anomaly: "unexpected_write", read: 10, write: 300 },
    { at: NOON - HOUR },
  ]);
  const recent = { ts: new Date(NOON - HOUR).toISOString(), character: "ada", model: "deepseek-chat", call_type: "message", anomaly: "unexpected_write", cache_read_tokens: 10, cache_write_tokens: 300 };
  const week: UsageResult = {
    mode: "anomalies",
    period: "7d",
    anomalies: [
      recent,
      { ts: new Date(NOON - 3 * DAY).toISOString(), character: "nova", model: "deepseek-reasoner", call_type: "wake", anomaly: "prefix_changed", cache_read_tokens: 20, cache_write_tokens: 900 },
    ],
  };
  expect(await report(path, { anomalies: true })).toEqual(week);
  expect(await report(path, { anomalies: true }, { timezone: "utc", budgets: [{ name: "daily", period: "day", cost_usd: 10 }] })).toEqual(week);
  for (const last of ["4h", "today"]) expect(await report(path, { anomalies: true, last })).toEqual({ mode: "anomalies", period: last, anomalies: [recent] });
  const all = await report(path, { anomalies: true, last: "all" });
  expect(all.mode === "anomalies" ? [all.period, all.anomalies.length] : all).toEqual(["all", 3]);
});

test("a character's Anthropic cache counts as warm after its last read for as long as that call asked it to last, and for an hour when it didn't say", async () => {
  const { path } = ledgerWith([
    { at: NOON - HOUR, character: "nova", provider: "anthropic", model: "claude-opus-4-6", read: 500, state: "warm" },
    { at: NOON - HOUR + 1000, character: "ada", provider: "anthropic", model: "claude-opus-4-6", read: 500, state: "warm" },
    { at: NOON - HOUR + 1000, character: "bo", provider: "anthropic", model: "claude-opus-4-6", read: 500, state: "warm", ttl: null },
    { at: NOON - HOUR, character: "eve", provider: "anthropic", model: "claude-opus-4-6", read: 500, state: "warm", ttl: null },
    { at: NOON - 5 * MINUTE, character: "cy", provider: "anthropic", model: "claude-opus-4-6", read: 500, state: "warm", ttl: "5m" },
    { at: NOON - 5 * MINUTE + 1000, character: "dee", provider: "anthropic", model: "claude-opus-4-6", read: 500, state: "warm", ttl: "5m" },
  ]);
  expect((await summaryOf(path)).cache_health).toEqual([
    { character: "dee", state: "warm", streak: 1 },
    { character: "cy", state: "cold", streak: 1 },
    { character: "eve", state: "cold", streak: 1 },
    { character: "bo", state: "warm", streak: 1 },
    { character: "ada", state: "warm", streak: 1 },
    { character: "nova", state: "cold", streak: 1 },
  ]);
});

test("the summary counts the anomalies of the last seven days, and how many of the period's calls found the cache warm or cold, with the tokens they read and wrote", async () => {
  const { path } = ledgerWith([
    { at: NOON - 8 * DAY, state: "cold", anomaly: "unexpected_write", write: 900 },
    { at: NOON - 5 * DAY, state: "cold", anomaly: "keepalive_miss", write: 700 },
    { at: NOON - DAY, state: "cold", anomaly: "unexpected_write", read: 10, write: 500 },
    { at: NOON - HOUR, state: "warm", read: 800, write: 20 },
    { at: NOON - HOUR, state: "warm", read: 900, write: 30 },
  ]);
  const summary = await summaryOf(path, { last: "week" });
  expect(summary.anomaly_count_7d).toBe(2);
  expect(summary.cache_coverage).toEqual([
    { state: "warm", reason: null, calls: 2, cache_read_tokens: 1700, cache_write_tokens: 50 },
    { state: "cold", reason: null, calls: 1, cache_read_tokens: 10, cache_write_tokens: 500 },
  ]);
});

test("calls still pending or unresolved are counted with the cost they put at risk, and finished ones are left out", async () => {
  const attempts = [
    { status: "pending", cost: 0.25 },
    { status: "pending", cost: 0.5 },
    { status: "unresolved", cost: 0.125 },
    { status: "finished", cost: 8 },
  ];
  const { path } = ledgerWith([], attempts);
  const expected = { pending: 2, unresolved: 1, estimated_cost_at_risk: 0.875 };
  expect((await summaryOf(path)).call_attempts).toEqual(expected);
  const budget = await report(path, { budget: true });
  expect(budget.mode === "budget" ? budget.call_attempts : undefined).toEqual(expected);

  const { path: idle } = ledgerWith();
  expect((await summaryOf(idle)).call_attempts).toEqual({ pending: 0, unresolved: 0, estimated_cost_at_risk: 0 });
});

test("the summary carries Claude's plan limits once they are known, and reads them again once the last reading is over a minute old", async () => {
  let used = 0.2;
  const check = (): ClaudePlanCheck => ({
    status: "ok",
    poll: { subscription_type: "pro", five_hour: { percent_used: used, resets_at: "2026-03-18T15:00:00+00:00" }, seven_day: null },
  });
  configureClaudePlanLimits({ home: mkdtempSync(testTmp("usage-plan-")), fetch: () => Promise.resolve(check()) });
  const { path } = ledgerWith();
  const planUsed = async (now: number): Promise<number[] | undefined> =>
    (await summaryOf(path, {}, UTC, now)).claude_plan_limits?.windows.map((window) => window.percent_used);

  expect((await summaryOf(path)).claude_plan_limits).toBeNull();
  await refreshClaudePlanLimits(0, NOON);
  used = 0.5;
  expect(await planUsed(NOON + 30_000)).toEqual([0.2]);
  await refreshClaudePlanLimits(Number.POSITIVE_INFINITY, NOON + 30_000);
  expect(await planUsed(NOON + 30_000)).toEqual([0.2]);
  expect(await planUsed(NOON + 2 * 60_000)).toEqual([0.2]);
  await refreshClaudePlanLimits(Number.POSITIVE_INFINITY, NOON + 2 * 60_000);
  expect(await planUsed(NOON + 2 * 60_000)).toEqual([0.5]);
});

test("a budget report carries Claude's plan limits only when the caller asks for them", async () => {
  configureClaudePlanLimits({
    home: mkdtempSync(testTmp("usage-plan-")),
    fetch: () => Promise.resolve({ status: "ok", poll: { subscription_type: "pro", five_hour: { percent_used: 0.3, resets_at: "2026-03-18T15:00:00+00:00" }, seven_day: null } }),
  });
  const { path } = ledgerWith();
  await refreshClaudePlanLimits(0, NOON);
  const budget = (claudePlanLimits: boolean) => usageReport({ ledger: path, args: { budget: true }, usage: UTC, claudePlanLimits }, { now: NOON });
  const asked = await budget(true);
  expect(asked.mode === "budget" ? asked.claude_plan_limits?.windows.map((window) => window.percent_used) : undefined).toEqual([0.3]);
  expect("claude_plan_limits" in await budget(false)).toBe(false);
});

test("a usage report carries agy's limits when the caller asks: all of them in a summary, and the chat model's in a budget report", async () => {
  let reads = 0;
  configureAgyAccount(() => {
    reads += 1;
    return Promise.resolve({ signedIn: true, detail: "", limits: [
      { group: "Gemini Models", label: "Weekly Limit Remaining", percentLeft: 40, resetsAt: "2026-03-20T12:00:00Z" },
      { group: "Claude and GPT models", label: "Weekly Limit Remaining", percentLeft: 100, resetsAt: "2026-03-20T12:00:00Z" },
    ] });
  });
  try {
    const { path } = ledgerWith();
    const asked = (args: Record<string, unknown>, agyPlanLimits?: { model?: string }) =>
      usageReport({ ledger: path, args, usage: UTC, ...(agyPlanLimits === undefined ? {} : { agyPlanLimits }) }, { now: NOON });
    const groups = (result: UsageResult): unknown => result.mode === "summary" || result.mode === "budget"
      ? result.agy_plan_limits?.groups.map((group) => [group.name, group.windows.map((window) => window.percent_used)])
      : "other";
    expect(groups(await asked({}, {}))).toEqual([["Gemini Models", [0.6]], ["Claude and GPT models", [0]]]);
    expect(groups(await asked({ budget: true }, { model: "gemini-4-carbon" }))).toEqual([["Gemini Models", [0.6]]]);
    const without = await asked({});
    expect([without.mode === "summary" ? without.agy_plan_limits : "other", "agy_plan_limits" in await asked({ budget: true }), reads]).toEqual([null, false, 1]);
  } finally {
    configureAgyAccount();
  }
});

const CHAT_RATE = { id: "deepseek/deepseek-chat", pricing: { prompt: "0.000001", completion: "0.000002" } };

const costs = (db: Database): Array<number | null> =>
  (db.query("SELECT total_cost FROM calls ORDER BY id").all() as Array<{ total_cost: number | null }>).map((row) => row.total_cost);

test("a sweep prices only the calls that have no cost, and a forced one reprices every catalog-priced call but none the provider or a subscription priced", async () => {
  const { path, db } = ledgerWith([
    { at: NOON, cost: null },
    { at: NOON, cost: 99 },
    { at: NOON, source: "provider_reported", cost: 5 },
    { at: NOON, source: "subscription", cost: 0 },
  ]);
  catalogCarries(CHAT_RATE);
  const close = (actual: number | null, expected: number): boolean => actual !== null && Math.abs(actual - expected) < 1e-12;

  expect(await backfillLedgerCosts(path)).toEqual({ updated: 1, total: 1, failures: [] });
  expect(close(costs(db)[0] ?? null, 0.0012)).toBe(true);
  expect(costs(db).slice(1)).toEqual([99, 5, 0]);

  expect(await backfillLedgerCosts(path, true)).toEqual({ updated: 2, total: 2, failures: [] });
  expect(costs(db).map((cost) => close(cost, 0.0012))).toEqual([true, true, false, false]);
  expect(costs(db).slice(2)).toEqual([5, 0]);
});

test("a sweep names each model no catalog prices once, by the id it looked up, and passes over its calls without complaint", async () => {
  const { path, db } = ledgerWith([
    { at: NOON, provider: "anthropic", model: "claude-mystery-1-0", cost: null },
    { at: NOON, cost: null },
    { at: NOON, provider: "anthropic", model: "claude-mystery-1-0", cost: null },
  ]);
  catalogCarries(CHAT_RATE);
  const warnings = silenced("warn");
  expect(await backfillLedgerCosts(path)).toEqual({
    updated: 1,
    total: 3,
    failures: [{ model: "anthropic/claude-mystery-1-0", reason: "no pricing data for anthropic/claude-mystery-1.0" }],
  });
  expect(costs(db).map((cost) => cost === null)).toEqual([true, false, true]);
  expect(warnings()).toEqual([]);
});

test("a sweep of a ledger that can't be opened prices nothing", async () => {
  silenced("error");
  expect(await backfillLedgerCosts(join(testTmp("no-such-folder"), "missing", "ledger.db"))).toEqual({ updated: 0, total: 0, failures: [] });
});
