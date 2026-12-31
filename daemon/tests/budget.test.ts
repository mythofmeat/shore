import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";

import {
  budgetStatuses,
  enforceBudgetForCall,
  narrowestBudgetWindow,
  newlyCrossedBudgetWarnings,
  type BudgetCallContext,
  type BudgetStatus,
  type UsageBudgetConfig,
  type UsageConfig,
} from "../src/ledger/budget.ts";
import { Ledger } from "../src/ledger/store.ts";
import { required } from "../src/util/required.ts";
import { setTestEnv } from "./support/env.ts";

interface Spend {
  at: string;
  cost: number;
  character?: string;
  provider?: string;
  key?: string;
  model?: string;
  type?: string;
  finish?: string;
}

interface Attempt extends Spend {
  status?: string;
}

const ledgers: Ledger[] = [];
afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
});

function ledgerWith(spends: Spend[] = [], attempts: Attempt[] = []): Database {
  const ledger = Ledger.create(":memory:");
  ledgers.push(ledger);
  const db = ledger.database;
  const insertCall = db.query(
    `INSERT INTO calls (ts, character, provider, api_key_name, model, call_type, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, total_ms, ttft_ms, finish_reason, thinking_enabled, total_cost)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 10, 5, 0, 0, 100, 10, ?8, 0, ?7)`,
  );
  for (const s of spends) {
    insertCall.run(s.at, s.character ?? "aria", s.provider ?? "anthropic", s.key ?? "default", s.model ?? "claude-opus-4-6", s.type ?? "message", s.cost, s.finish ?? "end_turn");
  }
  const insertAttempt = db.query(
    `INSERT INTO call_attempts (id, started_at, status, character, provider, api_key_name, model, call_type, estimated_cost)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  );
  attempts.forEach((a, i) => {
    insertAttempt.run(`attempt-${String(i)}`, a.at, a.status ?? "pending", a.character ?? "aria", a.provider ?? "anthropic", a.key ?? "default", a.model ?? "claude-opus-4-6", a.type ?? "message", a.cost);
  });
  return db;
}

const NOON = Date.parse("2026-03-18T12:00:00Z");
const TODAY = "2026-03-18T09:00:00+00:00";
const NEW_YORK = { localZone: "America/New_York" };

const daily = (over: Partial<UsageBudgetConfig> = {}): UsageBudgetConfig => ({ name: "daily", period: "day", cost_usd: 2, ...over });
const weekly = (over: Partial<UsageBudgetConfig> = {}): UsageBudgetConfig => ({
  name: "weekly",
  period: "week",
  cost_usd: 7,
  reset_day_of_week: "monday",
  pace_period: "day",
  ...over,
});
const inUtc = (...budgets: UsageBudgetConfig[]): UsageConfig => ({ timezone: "utc", budgets });
const call = (over: Partial<BudgetCallContext> = {}): BudgetCallContext => ({
  provider: "anthropic",
  api_key_name: "default",
  model: "claude-opus-4-6",
  call_type: "message",
  character: "aria",
  ...over,
});

function statusOf(db: Database, budget: UsageBudgetConfig, now = NOON): BudgetStatus {
  return required(budgetStatuses(db, inUtc(budget), now, NEW_YORK)[0]);
}

function blockOf(db: Database, budget: UsageBudgetConfig, projectedCost?: number) {
  return enforceBudgetForCall(db, inUtc(budget), call(), NOON, projectedCost === undefined ? NEW_YORK : { ...NEW_YORK, projectedCost });
}

function paceAt(db: Database, budget: UsageBudgetConfig, at: string): Record<string, unknown> {
  const pace = required(statusOf(db, budget, Date.parse(at)).pace);
  return Object.fromEntries(Object.entries(pace).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(9)) : v]));
}

const FILTERS: [string, Partial<UsageBudgetConfig>, Partial<Spend>, Partial<Spend>][] = [
  ["character", { character: "aria" }, {}, { character: "kai" }],
  ["provider", { provider: "anthropic" }, {}, { provider: "openai" }],
  ["api key", { api_key: "default" }, {}, { key: "spare" }],
  ["model", { model: "claude-opus-4-6" }, { provider: "openrouter" }, { model: "claude-haiku-4-5" }],
  ["model of one provider", { model: "anthropic:claude-opus-4-6" }, {}, { model: "claude-haiku-4-5" }],
  ["model of a provider that isn't the only one to have it", { model: "anthropic:claude-opus-4-6" }, {}, { provider: "openrouter" }],
  ["model with a colon in its name", { model: "qwen:70b" }, { model: "qwen:70b" }, { provider: "qwen", model: "8b" }],
  ["call type", { call_type: "message" }, {}, { type: "wake" }],
  ["usage kind", { usage_kinds: ["keepalive"] }, { type: "keepalive" }, {}],
];

describe("what a budget reports", () => {
  test("a budget given only a cost is a daily one, warns at 80% and 100%, and is numbered by its place", () => {
    const db = ledgerWith([{ at: TODAY, cost: 8 }]);
    expect(budgetStatuses(db, inUtc({ cost_usd: 10 }), NOON, NEW_YORK)).toStrictEqual([
      {
        name: "budget 1",
        period: "day",
        period_start: "2026-03-18T00:00:00+00:00",
        period_end: "2026-03-19T00:00:00+00:00",
        reset_at: "2026-03-19T00:00:00+00:00",
        timezone: "utc",
        current_cost: 8,
        cost_limit: 10,
        percent_used: 0.8,
        status: "warning",
        action: "warn",
        effective_action: "warn",
        warning_thresholds: [0.8, 1],
        crossed_warn_at: [0.8],
        over_limit: false,
        compaction_allowed_over_budget: false,
        filters: { character: null, provider: null, api_key: null, model: null, call_type: null, usage_kind: [] },
      },
    ]);
  });

  test("a budget without a name goes by its place in the list, and a name is trimmed", () => {
    const names = budgetStatuses(ledgerWith(), inUtc({ cost_usd: 1 }, { name: "  ", cost_usd: 1 }, { name: " groceries ", cost_usd: 1 }), NOON, NEW_YORK).map((s) => s.name);
    expect(names).toEqual(["budget 1", "budget 2", "groceries"]);
  });

  test("a budget is ok until a warning threshold, warns past one, and is over its limit once spending reaches it", () => {
    const budget = daily({ warn_fractions: [0.5, 0.75], limit_action: "block", warn_action: "pause_wakes" });
    const at = (spent: number) => {
      const s = statusOf(ledgerWith(spent === 0 ? [] : [{ at: TODAY, cost: spent }]), budget);
      return [s.status, s.crossed_warn_at, s.effective_action, s.over_limit];
    };
    expect(at(0)).toEqual(["ok", [], "block", false]);
    expect(at(1)).toEqual(["warning", [0.5], "pause_wakes", false]);
    expect(at(1.6)).toEqual(["warning", [0.5, 0.75], "pause_wakes", false]);
    expect(at(2)).toEqual(["over_limit", [0.5, 0.75], "block", true]);
  });

  test("warning thresholds are sorted, and ones a rounding error apart count once", () => {
    const status = statusOf(ledgerWith([{ at: TODAY, cost: 1 }]), daily({ warn_fractions: [1, 0.3, 0.5, 0.1 + 0.2, 1 + Number.EPSILON] }));
    expect(status.warning_thresholds).toEqual([0.3, 0.5, 1, 1 + Number.EPSILON]);
    expect(status.crossed_warn_at).toEqual([0.3, 0.5]);
  });

  test("a week can reset on any day", () => {
    const starts = (["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const).map(
      (day) => statusOf(ledgerWith(), { period: "week", cost_usd: 1, reset_day_of_week: day }).period_start,
    );
    expect(starts).toEqual(["16", "17", "18", "12", "13", "14", "15"].map((d) => `2026-03-${d}T00:00:00+00:00`));
  });

  test("a daily budget starts over at midnight on the host's clock, or at midnight in UTC when asked to", () => {
    setTestEnv("TZ", "Africa/Johannesburg");
    const startsOver = (timezone: string) => required(budgetStatuses(ledgerWith(), { timezone, budgets: [daily()] }, NOON)[0]).reset_at;
    expect([startsOver("local"), startsOver("utc")]).toEqual(["2026-03-18T22:00:00+00:00", "2026-03-19T00:00:00+00:00"]);
  });

  test.each(FILTERS)("a budget filtered by %s is spent only by the finished calls it names", (_name, filter, matching, other) => {
    const db = ledgerWith([
      { at: TODAY, cost: 0.5, ...matching },
      { at: TODAY, cost: 0.25, ...other },
    ]);
    expect(statusOf(db, daily({ cost_usd: 10, ...filter })).current_cost).toBe(0.5);
  });
});

describe("calls still in flight", () => {
  test("pending and unresolved calls count toward the budget, and finished or earlier ones don't", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1 }], [
      { at: "2026-03-18T10:00:00+00:00", cost: 0.25 },
      { at: "2026-03-18T11:00:00+00:00", cost: 0.5, status: "unresolved" },
      { at: "2026-03-18T11:30:00+00:00", cost: 2, status: "completed" },
      { at: "2026-03-17T23:00:00+00:00", cost: 4 },
    ]);
    expect(statusOf(db, daily({ cost_usd: 10 })).current_cost).toBe(1.75);
  });

  test.each(FILTERS)("a budget filtered by %s counts only the calls in flight it names", (_name, filter, matching, other) => {
    const db = ledgerWith([], [
      { at: TODAY, cost: 0.5, ...matching },
      { at: TODAY, cost: 0.25, ...other },
    ]);
    expect(statusOf(db, daily({ cost_usd: 10, ...filter })).current_cost).toBe(0.5);
  });

  test("filters left empty count every call in flight", () => {
    const db = ledgerWith([], [
      { at: TODAY, cost: 0.5 },
      { at: TODAY, cost: 0.25, character: "kai", provider: "openai", key: "spare", model: "claude-haiku-4-5", type: "wake" },
    ]);
    const unfiltered = daily({ cost_usd: 10, character: null, provider: null, api_key: null, model: null, call_type: null });
    expect(statusOf(db, unfiltered).current_cost).toBe(0.75);
    expect(statusOf(db, daily({ cost_usd: 10 })).current_cost).toBe(0.75);
  });

  test("usage kinds that no call type falls under count nothing", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1 }], [{ at: TODAY, cost: 0.5 }]);
    expect(statusOf(db, daily({ cost_usd: 10, usage_kinds: ["bogus"] })).current_cost).toBe(0);
  });

  test("a call in flight whose estimate is not a finite number adds nothing", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1 }], [{ at: TODAY, cost: Number.POSITIVE_INFINITY }]);
    expect(statusOf(db, daily({ cost_usd: 10 })).current_cost).toBe(1);
  });
});

describe("a budget's pace", () => {
  const THURSDAY_NOON = "2026-03-19T12:00:00Z";
  const ordinaryDay = {
    period: "day",
    window_start: "2026-03-19T00:00:00+00:00",
    window_end: "2026-03-20T00:00:00+00:00",
    periods_remaining: 4,
    status: "ok",
    action: "warn",
    effective_action: "warn",
    warning_thresholds: [0.8, 1],
    crossed_warn_at: [],
    over_limit: false,
  };

  test("what earlier days leave unspent rolls over to today", () => {
    const db = ledgerWith([
      { at: "2026-03-16T00:00:00+00:00", cost: 0.5 },
      { at: "2026-03-17T08:00:00+00:00", cost: 0.25 },
      { at: "2026-03-18T09:00:00+00:00", cost: 0.75 },
      { at: "2026-03-19T00:00:00+00:00", cost: 0.5 },
    ]);
    const expected = { ...ordinaryDay, allowance: 2.5, base_allowance: 1, rollover: 1.5, debt_adjustment: 0, current_cost: 0.5, remaining: 2, percent_used: 0.2 };
    expect(paceAt(db, weekly(), THURSDAY_NOON)).toStrictEqual(expected);
    expect(paceAt(db, weekly(), "2026-03-19T00:00:00Z")).toStrictEqual(expected);
  });

  test("overspending one day is paid back over the days left, out of what later days leave unspent first", () => {
    const db = ledgerWith([
      { at: "2026-03-16T12:00:00+00:00", cost: 3 },
      { at: "2026-03-18T12:00:00+00:00", cost: 0.25 },
      { at: "2026-03-19T06:00:00+00:00", cost: 0.5 },
    ]);
    expect(paceAt(db, weekly(), THURSDAY_NOON)).toStrictEqual({
      ...ordinaryDay,
      allowance: 0.9375,
      base_allowance: 0.9375,
      rollover: 0,
      debt_adjustment: 0.0625,
      current_cost: 0.5,
      remaining: 0.4375,
      percent_used: 0.533333333,
    });
  });

  test("an overspend smaller than a day's share is paid off by the next day, and the rest of that day still rolls over", () => {
    const db = ledgerWith([{ at: "2026-03-16T12:00:00+00:00", cost: 1.5 }]);
    expect(paceAt(db, weekly(), "2026-03-18T12:00:00Z")).toStrictEqual({
      ...ordinaryDay,
      window_start: "2026-03-18T00:00:00+00:00",
      window_end: "2026-03-19T00:00:00+00:00",
      periods_remaining: 5,
      allowance: 1.5,
      base_allowance: 1,
      rollover: 0.5,
      debt_adjustment: 0,
      current_cost: 0,
      remaining: 1.5,
      percent_used: 0,
    });
  });

  test("overspending is taken from what has rolled over before it becomes debt", () => {
    const db = ledgerWith([
      { at: "2026-03-17T12:00:00+00:00", cost: 1.5 },
      { at: "2026-03-18T12:00:00+00:00", cost: 3 },
    ]);
    expect(paceAt(db, weekly(), THURSDAY_NOON)).toStrictEqual({
      ...ordinaryDay,
      allowance: 0.625,
      base_allowance: 0.625,
      rollover: 0,
      debt_adjustment: 0.375,
      current_cost: 0,
      remaining: 0.625,
      percent_used: 0,
    });
  });

  test("on the first day the allowance is an even share, and calls in flight count against it", () => {
    const db = ledgerWith([{ at: "2026-03-16T09:00:00+00:00", cost: 0.25 }], [{ at: "2026-03-16T10:00:00+00:00", cost: 0.25 }]);
    expect(paceAt(db, weekly(), "2026-03-16T12:00:00Z")).toStrictEqual({
      ...ordinaryDay,
      window_start: "2026-03-16T00:00:00+00:00",
      window_end: "2026-03-17T00:00:00+00:00",
      periods_remaining: 7,
      allowance: 1,
      base_allowance: 1,
      rollover: 0,
      debt_adjustment: 0,
      current_cost: 0.5,
      remaining: 0.5,
      percent_used: 0.5,
    });
  });

  test("a pace as long as its budget allows the whole budget, and is over once that is spent", () => {
    const db = ledgerWith([{ at: TODAY, cost: 2 }]);
    expect(paceAt(db, daily({ pace_period: "day" }), "2026-03-18T12:00:00Z")).toStrictEqual({
      ...ordinaryDay,
      window_start: "2026-03-18T00:00:00+00:00",
      window_end: "2026-03-19T00:00:00+00:00",
      periods_remaining: 1,
      allowance: 2,
      base_allowance: 2,
      rollover: 0,
      debt_adjustment: 0,
      current_cost: 2,
      remaining: 0,
      percent_used: 1,
      status: "over_limit",
      crossed_warn_at: [0.8, 1],
      over_limit: true,
    });
  });

  test("a week cut short by the end of the month gets its share of a week", () => {
    const db = ledgerWith([{ at: "2026-03-30T09:00:00+00:00", cost: 1 }]);
    const monthly: UsageBudgetConfig = { name: "monthly", period: "month", cost_usd: 31, pace_period: "week" };
    expect(paceAt(db, monthly, "2026-03-30T12:00:00Z")).toStrictEqual({
      ...ordinaryDay,
      period: "week",
      window_start: "2026-03-29T00:00:00+00:00",
      window_end: "2026-04-01T00:00:00+00:00",
      periods_remaining: 0.428571429,
      allowance: 31,
      base_allowance: 3,
      rollover: 28,
      debt_adjustment: 0,
      current_cost: 1,
      remaining: 30,
      percent_used: 0.032258065,
    });
  });

  test("an hourly pace runs from the top of the hour", () => {
    const db = ledgerWith();
    expect(paceAt(db, daily({ cost_usd: 24, pace_period: "hour" }), "2026-03-18T12:30:00Z")).toStrictEqual({
      ...ordinaryDay,
      period: "hour",
      window_start: "2026-03-18T12:00:00+00:00",
      window_end: "2026-03-18T13:00:00+00:00",
      periods_remaining: 12,
      allowance: 13,
      base_allowance: 1,
      rollover: 12,
      debt_adjustment: 0,
      current_cost: 0,
      remaining: 13,
      percent_used: 0,
    });
  });

  test("a pace with nothing to allow is fully used", () => {
    expect(paceAt(ledgerWith(), weekly({ cost_usd: 0 }), "2026-03-18T12:00:00Z")).toStrictEqual({
      ...ordinaryDay,
      window_start: "2026-03-18T00:00:00+00:00",
      window_end: "2026-03-19T00:00:00+00:00",
      periods_remaining: 5,
      allowance: 0,
      base_allowance: 0,
      rollover: 0,
      debt_adjustment: 0,
      current_cost: 0,
      remaining: 0,
      percent_used: 1,
      status: "over_limit",
      crossed_warn_at: [0.8, 1],
      over_limit: true,
    });
  });

  test("a monthly pace adds nothing to a budget", () => {
    expect(statusOf(ledgerWith(), weekly({ pace_period: "month" }))).not.toHaveProperty("pace");
    expect(statusOf(ledgerWith(), weekly({ pace_period: null }))).not.toHaveProperty("pace");
  });
});

describe("the window usage is shown for by default", () => {
  test("is the one that started last, a pace's own window counting as its budget's", () => {
    const config = inUtc(weekly({ pace_period: "hour" }), daily());
    expect(narrowestBudgetWindow(config, NOON, NEW_YORK)).toEqual({ start: Date.parse("2026-03-18T12:00:00Z"), period: "hour", budget_name: "weekly" });
  });

  test("goes to the first of two that started together", () => {
    const config = inUtc(daily({ name: "first" }), { name: "second", period: "week", cost_usd: 7, reset_day_of_week: "wednesday" });
    expect(narrowestBudgetWindow(config, NOON, NEW_YORK)).toEqual({ start: Date.parse("2026-03-18T00:00:00Z"), period: "day", budget_name: "first" });
  });

  test("is the budget's own window when its pace is a month", () => {
    const config = inUtc({ name: "monthly", period: "month", cost_usd: 31, pace_period: "month" });
    expect(narrowestBudgetWindow(config, NOON, NEW_YORK)).toEqual({ start: Date.parse("2026-03-01T00:00:00Z"), period: "month", budget_name: "monthly" });
  });

  test("does not exist without budgets", () => {
    expect(narrowestBudgetWindow({ timezone: "utc" }, NOON, NEW_YORK)).toBeUndefined();
    expect(narrowestBudgetWindow(inUtc(), NOON, NEW_YORK)).toBeUndefined();
  });
});

describe("stopping a call", () => {
  const resets = { reset_at: "2026-03-19T00:00:00+00:00", period: "day" } as const;
  const pacedFromToday = (over: Partial<UsageBudgetConfig> = {}) => weekly({ reset_day_of_week: "wednesday", ...over });

  test("a budget over its limit says by how much and when it resets", () => {
    const db = ledgerWith([{ at: TODAY, cost: 2.5 }]);
    expect(blockOf(db, daily({ limit_action: "block" }))).toStrictEqual({
      budget_name: "daily",
      action: "block",
      current_cost: 2.5,
      cost_limit: 2,
      ...resets,
      scope: "budget",
      message: 'Shore usage budget "daily" is over limit ($2.50/$2.00 for Day); action Block; resets at 2026-03-19T00:00:00+00:00',
      summary: 'budget "daily" is over its day limit ($2.50/$2.00); resets 2026-03-19 12:00 AM',
    });
  });

  test("a tool loop that would take a key's budget over its limit is refused with what it would cost", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1.5 }]);
    expect(blockOf(db, daily({ limit_action: "block", api_key: "default" }), 0.75)).toStrictEqual({
      budget_name: "daily",
      api_key: "default",
      action: "block",
      current_cost: 1.5,
      cost_limit: 2,
      ...resets,
      scope: "budget",
      projected_cost: 0.75,
      message:
        'Shore usage budget "daily" would be exceeded by this tool loop ($1.50 spent plus up to $0.75 projected, against $2.00 for Day); ' +
        "refused before starting, so the turn is not abandoned partway; action Block; resets at 2026-03-19T00:00:00+00:00",
      summary: 'budget "daily" would be spent by this tool loop ($1.50/$2.00 plus up to $0.75); resets 2026-03-19 12:00 AM',
    });
  });

  test("a spent pace stops a call although the budget has room", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1 }]);
    expect(blockOf(db, pacedFromToday({ pace_action: "block" }))).toStrictEqual({
      budget_name: "weekly",
      action: "block",
      current_cost: 1,
      cost_limit: 1,
      ...resets,
      scope: "pace",
      message: 'Shore usage budget "weekly" day pace is exhausted ($1.00/$1.00); action Block; pace resets at 2026-03-19T00:00:00+00:00',
      summary: 'budget "weekly" day pace is spent ($1.00/$1.00); resets 2026-03-19 12:00 AM',
    });
  });

  test("a tool loop that would spend a key's pace is refused with what it would cost", () => {
    const db = ledgerWith([{ at: TODAY, cost: 0.5 }]);
    expect(blockOf(db, pacedFromToday({ pace_action: "block", api_key: "default" }), 0.5)).toStrictEqual({
      budget_name: "weekly",
      api_key: "default",
      action: "block",
      current_cost: 0.5,
      cost_limit: 1,
      ...resets,
      scope: "pace",
      projected_cost: 0.5,
      message:
        'Shore usage budget "weekly" would be exceeded by this tool loop ($0.50 spent plus up to $0.50 projected, against the day pace allowance of $1.00); ' +
        "refused before starting, so the turn is not abandoned partway; action Block; resets at 2026-03-19T00:00:00+00:00",
      summary: 'budget "weekly" day pace would be spent by this tool loop ($0.50/$1.00 plus up to $0.50); resets 2026-03-19 12:00 AM',
    });
  });

  test("a warning that blocks names the highest threshold passed, whatever order they were given in", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1.6 }]);
    expect(blockOf(db, daily({ warn_fractions: [0.75, 0.5, 0.9], warn_action: "block" }))).toStrictEqual({
      budget_name: "daily",
      action: "block",
      current_cost: 1.6,
      cost_limit: 2,
      ...resets,
      scope: "budget",
      warn_threshold: 0.75,
      message: 'Shore usage budget "daily" is past its 75% warning threshold ($1.60 spent, against $2.00 for Day); action Block; resets at 2026-03-19T00:00:00+00:00',
      summary: 'budget "daily" reached 75% ($1.60/$2.00); resets 2026-03-19 12:00 AM',
    });
  });

  test("a tool loop that would reach a key's blocking warning exactly is refused with what it would cost", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1 }]);
    expect(blockOf(db, daily({ warn_fractions: [0.5, 0.75], warn_action: "block", api_key: "default" }), 0.5)).toStrictEqual({
      budget_name: "daily",
      api_key: "default",
      action: "block",
      current_cost: 1,
      cost_limit: 2,
      ...resets,
      scope: "budget",
      warn_threshold: 0.75,
      projected_cost: 0.5,
      message:
        'Shore usage budget "daily" is past its 75% warning threshold ($1.00 spent plus up to $0.50 projected, against $2.00 for Day); action Block; resets at 2026-03-19T00:00:00+00:00',
      summary: 'budget "daily" reached 75% ($1.00/$2.00); resets 2026-03-19 12:00 AM',
    });
  });

  test("a blocking pace warning stops a call once its threshold is reached, and not before", () => {
    const budget = pacedFromToday({ pace_warn_fractions: [0.5], pace_warn_action: "block" });
    expect(blockOf(ledgerWith([{ at: TODAY, cost: 0.25 }]), budget)).toBeUndefined();
    expect(blockOf(ledgerWith([{ at: TODAY, cost: 0.6 }]), budget)).toStrictEqual({
      budget_name: "weekly",
      action: "block",
      current_cost: 0.6,
      cost_limit: 1,
      ...resets,
      scope: "pace",
      warn_threshold: 0.5,
      message:
        'Shore usage budget "weekly" is past its 50% warning threshold ($0.60 spent, against the day pace allowance of $1.00); action Block; resets at 2026-03-19T00:00:00+00:00',
      summary: 'budget "weekly" day pace reached 50% ($0.60/$1.00); resets 2026-03-19 12:00 AM',
    });
  });

  test("a tool loop that would reach a key's blocking pace warning is refused with what it would cost", () => {
    const db = ledgerWith([{ at: TODAY, cost: 0.25 }]);
    expect(blockOf(db, pacedFromToday({ pace_warn_fractions: [0.5], pace_warn_action: "block", api_key: "default" }), 0.25)).toStrictEqual({
      budget_name: "weekly",
      api_key: "default",
      action: "block",
      current_cost: 0.25,
      cost_limit: 1,
      ...resets,
      scope: "pace",
      warn_threshold: 0.5,
      projected_cost: 0.25,
      message:
        'Shore usage budget "weekly" is past its 50% warning threshold ($0.25 spent plus up to $0.25 projected, against the day pace allowance of $1.00); action Block; resets at 2026-03-19T00:00:00+00:00',
      summary: 'budget "weekly" day pace reached 50% ($0.25/$1.00); resets 2026-03-19 12:00 AM',
    });
  });

  test("a blocking warning below its threshold stops nothing", () => {
    expect(blockOf(ledgerWith([{ at: TODAY, cost: 0.75 }]), daily({ warn_fractions: [0.5], warn_action: "block" }))).toBeUndefined();
  });

  test("a warning that pauses wakes holds back only wakes once its threshold is reached", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1.6 }]);
    const config = inUtc(daily({ warn_fractions: [0.8], warn_action: "pause_wakes" }));
    const actionOn = (call_type: string) => enforceBudgetForCall(db, config, call({ call_type }), NOON, NEW_YORK)?.action;
    expect(["wake", "wake_tool_loop", "message", "tool_loop", "keepalive", "compaction"].map(actionOn)).toEqual(["pause_wakes", "pause_wakes", undefined, undefined, undefined, undefined]);
  });

  test("warning thresholds against a small limit are measured as a share of it", () => {
    const db = ledgerWith([{ at: TODAY, cost: 0.25 }]);
    expect(blockOf(db, daily({ cost_usd: 0.5, warn_fractions: [0.5, 1], warn_action: "block" }))?.warn_threshold).toBe(0.5);
  });

  test("against a limit of nothing, every threshold up to 100% counts as passed", () => {
    const block = blockOf(ledgerWith(), daily({ cost_usd: 0, warn_fractions: [0.5, 1.5], warn_action: "block" }));
    expect(block?.warn_threshold).toBe(0.5);
  });

  test("a call a subscription pays for is never stopped", () => {
    const db = ledgerWith([{ at: TODAY, cost: 5 }]);
    const config = inUtc(daily({ limit_action: "block" }));
    expect(enforceBudgetForCall(db, config, call({ provider: "opencode-go", model: "kimi-k3" }), NOON, NEW_YORK)).toBeUndefined();
    expect(enforceBudgetForCall(db, config, call(), NOON, NEW_YORK)?.budget_name).toBe("daily");
  });

  test("a budget whose spending can't be read lets the call through", () => {
    const unreadable = new Database(":memory:");
    try {
      expect(enforceBudgetForCall(unreadable, inUtc(daily({ cost_usd: 0, limit_action: "block" })), call(), NOON, NEW_YORK)).toBeUndefined();
    } finally {
      unreadable.close();
    }
  });

  test("nothing is stopped without budgets", () => {
    expect(enforceBudgetForCall(ledgerWith(), { timezone: "utc" }, call(), NOON, NEW_YORK)).toBeUndefined();
  });

  const KINDS_BY_CALL: Record<string, string[]> = {
    message: ["message", "message_no_tools", "message_with_tools"],
    tool_loop: ["message_with_tools", "tool_loop"],
    wake: ["wake"],
    wake_tool_loop: ["wake"],
    keepalive: ["keepalive"],
    compaction: ["compaction"],
    label: ["compaction"],
    dreaming: ["dreaming"],
    dreaming_tool_loop: ["dreaming"],
    memory_query: ["memory_query"],
    subagent: ["subagent"],
    custom: [],
  };

  const kinds = [...new Set(Object.values(KINDS_BY_CALL).flat())];

  test("a budget limited to usage kinds stops exactly the call types those kinds cover", () => {
    const db = ledgerWith();
    for (const [callType, covering] of Object.entries(KINDS_BY_CALL)) {
      for (const kind of kinds) {
        const config = inUtc(daily({ cost_usd: 0, limit_action: "block", usage_kinds: [kind] }));
        const stopped = enforceBudgetForCall(db, config, call({ call_type: callType }), NOON, NEW_YORK) !== undefined;
        expect(stopped, `${callType} under ${kind}`).toBe(covering.includes(kind));
      }
    }
  });

  test("a budget limited to usage kinds is spent by the finished calls that it stops, a reply's by whether it went on to use a tool", () => {
    const spent = (kind: string, type: string, finish: string): boolean =>
      statusOf(ledgerWith([{ at: TODAY, cost: 1, type, finish }]), daily({ cost_usd: 10, usage_kinds: [kind] })).current_cost === 1;
    for (const [callType, covering] of Object.entries(KINDS_BY_CALL)) {
      for (const kind of kinds) {
        expect(spent(kind, callType, "end_turn"), `${callType} under ${kind}`).toBe(covering.includes(kind) && !(callType === "message" && kind === "message_with_tools"));
        expect(spent(kind, callType, "tool_use"), `${callType} with a tool under ${kind}`).toBe(covering.includes(kind) && !(callType === "message" && kind === "message_no_tools"));
      }
    }
    const both = ledgerWith([{ at: TODAY, cost: 1 }, { at: TODAY, cost: 2, type: "wake" }, { at: TODAY, cost: 4, type: "keepalive" }]);
    expect(statusOf(both, daily({ cost_usd: 10, usage_kinds: ["message", "wake"] })).current_cost).toBe(3);
  });
});

describe("how amounts are written", () => {
  test.each<[number, number, string]>([
    [0.125, 0.125, "$0.12/$0.12"],
    [0.375, 0.01, "$0.38/$0.01"],
    [0.006, 0.006, "$0.01/$0.01"],
    [1e20, 6e14, "$100000000000000000000.00/$600000000000000.00"],
    [-1.5, -2, "$-1.50/$-2.00"],
    [0, -0, "$0.00/$-0.00"],
    [0, Number.NEGATIVE_INFINITY, "$0.00/$-inf"],
  ])("$%p spent against a limit of $%p reads %s", (spent, limit, shown) => {
    const db = ledgerWith(spent === 0 ? [] : [{ at: TODAY, cost: spent }]);
    expect(blockOf(db, daily({ cost_usd: limit, limit_action: "block" }))?.message).toBe(
      `Shore usage budget "daily" is over limit (${shown} for Day); action Block; resets at 2026-03-19T00:00:00+00:00`,
    );
  });

  test("a limit that isn't a finite number is written as inf or NaN", () => {
    const db = ledgerWith();
    expect(blockOf(db, daily({ cost_usd: Number.POSITIVE_INFINITY, warn_fractions: [0], warn_action: "block" }))?.message).toBe(
      'Shore usage budget "daily" is past its 0% warning threshold ($0.00 spent, against $inf for Day); action Block; resets at 2026-03-19T00:00:00+00:00',
    );
    expect(blockOf(db, daily({ cost_usd: Number.NaN, warn_fractions: [0.5], warn_action: "block" }))?.message).toBe(
      'Shore usage budget "daily" is past its 50% warning threshold ($0.00 spent, against $NaN for Day); action Block; resets at 2026-03-19T00:00:00+00:00',
    );
  });
});

describe("warning about a budget", () => {
  const warningsOf = (db: Database, ...budgets: UsageBudgetConfig[]) => newlyCrossedBudgetWarnings(db, inUtc(...budgets), NOON, NEW_YORK);
  const recorded = (db: Database) => db.query("SELECT budget_name, period_start, threshold, created_at FROM usage_budget_warnings ORDER BY id").all();
  const today = { period: "day", period_start: "2026-03-18T00:00:00+00:00", reset_at: "2026-03-19T00:00:00+00:00", reset_at_display: "2026-03-18 08:00 PM" } as const;

  test("each threshold is announced once, by the highest one just passed, with the reset in local time", () => {
    const db = ledgerWith([{ at: TODAY, cost: 1.6 }]);
    const budget = daily({ warn_fractions: [0.5, 0.75] });
    expect(warningsOf(db, budget)).toStrictEqual([
      {
        budget: "daily",
        message: 'Usage budget "daily" reached 75% ($1.60/$2.00); resets at 2026-03-18 08:00 PM.',
        current_cost: 1.6,
        cost_limit: 2,
        percent_used: 0.8,
        crossed_warn_at: [0.5, 0.75],
        ...today,
        scope: "budget",
      },
    ]);
    expect(warningsOf(db, budget)).toEqual([]);
    expect(recorded(db)).toEqual([
      { budget_name: "daily", period_start: "2026-03-18T00:00:00+00:00", threshold: "0.500000", created_at: "2026-03-18T12:00:00+00:00" },
      { budget_name: "daily", period_start: "2026-03-18T00:00:00+00:00", threshold: "0.750000", created_at: "2026-03-18T12:00:00+00:00" },
    ]);
  });

  test("a budget over its limit is announced at 100% every time once its thresholds have been", () => {
    const db = ledgerWith([{ at: TODAY, cost: 2.5 }]);
    const budget = daily({ warn_fractions: [0.5] });
    const announced = { budget: "daily", current_cost: 2.5, cost_limit: 2, percent_used: 1.25, ...today, scope: "budget" as const };
    expect(warningsOf(db, budget)).toStrictEqual([{ ...announced, message: 'Usage budget "daily" reached 50% ($2.50/$2.00); resets at 2026-03-18 08:00 PM.', crossed_warn_at: [0.5] }]);
    const again = [{ ...announced, message: 'Usage budget "daily" reached 100% ($2.50/$2.00); resets at 2026-03-18 08:00 PM.', crossed_warn_at: [1] }];
    expect(warningsOf(db, budget)).toStrictEqual(again);
    expect(warningsOf(db, budget)).toStrictEqual(again);
  });

  test("a pace is announced on its own, and kept apart from its budget even when their windows start together", () => {
    const db = ledgerWith([{ at: TODAY, cost: 6 }]);
    const budget = weekly({ reset_day_of_week: "wednesday" });
    expect(warningsOf(db, budget)).toStrictEqual([
      {
        budget: "weekly",
        message: 'Usage budget "weekly" reached 80% ($6.00/$7.00); resets at 2026-03-24 08:00 PM.',
        current_cost: 6,
        cost_limit: 7,
        percent_used: 6 / 7,
        crossed_warn_at: [0.8],
        period: "week",
        period_start: "2026-03-18T00:00:00+00:00",
        reset_at: "2026-03-25T00:00:00+00:00",
        reset_at_display: "2026-03-24 08:00 PM",
        scope: "budget",
      },
      {
        budget: "weekly",
        message: 'Usage budget "weekly" day pace reached 100% ($6.00/$1.00); pace resets at 2026-03-18 08:00 PM.',
        current_cost: 6,
        cost_limit: 1,
        percent_used: 6,
        crossed_warn_at: [0.8, 1],
        ...today,
        scope: "pace",
      },
    ]);
    expect(recorded(db).map((row) => (row as { threshold: string }).threshold)).toEqual(["0.800000", "pace:0.800000", "pace:1.000000"]);
  });

  test("a pace that passes a threshold its budget hasn't is announced alone", () => {
    const db = ledgerWith([{ at: TODAY, cost: 0.9 }]);
    expect(warningsOf(db, weekly({ reset_day_of_week: "wednesday" }))).toStrictEqual([
      {
        budget: "weekly",
        message: 'Usage budget "weekly" day pace reached 80% ($0.90/$1.00); pace resets at 2026-03-18 08:00 PM.',
        current_cost: 0.9,
        cost_limit: 1,
        percent_used: 0.9,
        crossed_warn_at: [0.8],
        ...today,
        scope: "pace",
      },
    ]);
  });

  test.each<[string, Partial<UsageBudgetConfig>, number, string]>([
    ["80% when neither it nor its budget has thresholds", {}, 0.8, "80% ($0.80/$1.00)"],
    ["its budget's thresholds when it has none", { warn_fractions: [0.6] }, 0.6, "60% ($0.60/$1.00)"],
    ["its own thresholds", { pace_warn_fractions: [0.5] }, 0.5, "50% ($0.50/$1.00)"],
  ])("a pace is announced at %s", (_name, settings, spent, reached) => {
    const db = ledgerWith([{ at: TODAY, cost: spent }]);
    expect(warningsOf(db, weekly({ reset_day_of_week: "wednesday", ...settings })).map((warning) => warning.message)).toEqual([
      `Usage budget "weekly" day pace reached ${reached}; pace resets at 2026-03-18 08:00 PM.`,
    ]);
  });
});
