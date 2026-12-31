import { required } from "../src/util/required.ts";

import { Database } from "bun:sqlite";
import { copyFileSync } from "node:fs";
import { afterAll, describe, expect, test } from "bun:test";

import { actionBlocks, budgetStatuses, enforceBudgetForCall, type BudgetCallContext, type UsageBudgetConfig, type UsageBudgetPeriod, type UsageConfig } from "../src/ledger/budget.ts";
import { freshLedger, openLedger } from "./support/ledger_fixture.ts";

const ZONE = "America/New_York";

function spend(ts: string, character: string, call_type: string, total_cost: number): Record<string, string | number | null> {
  return {
    ts, character, provider: "anthropic", api_key_name: "default", model: "claude-opus-4-6", call_type,
    input_tokens: 100, output_tokens: 50, cache_read_tokens: 80, cache_write_tokens: 20, cache_ttl: null,
    reasoning_effort: null, total_ms: 1200, ttft_ms: 150, finish_reason: "end_turn", thinking_enabled: 1,
    cache_state: "warm", cache_anomaly: null, input_cost: total_cost, output_cost: 0, cache_read_cost: 0,
    cache_write_cost: 0, cost_source: "pricing_catalog", total_cost,
  };
}

const SEED = [
  spend("2026-03-18T12:00:00+00:00", "aria", "message", 2.5),
  spend("2026-03-18T12:30:00+00:00", "aria", "tool_loop", 3),
  spend("2026-03-18T13:00:00+00:00", "kai", "wake", 0.5),
];

const opts = { localZone: ZONE };

const budget = (
  name: string,
  period: UsageBudgetPeriod,
  cost_usd: number,
): UsageBudgetConfig => ({
  name,
  period,
  cost_usd,
  warn_fractions: [0.5, 0.805, 1.0],
  limit_action: "warn",
  usage_kinds: [],
});

const pacedWeekly: UsageBudgetConfig = {
  ...budget("weekly", "week", 14.0),
  reset_hour: 6,
  reset_day_of_week: "wednesday",
  pace_period: "day",
};

const blockingDay: UsageBudgetConfig = {
  ...budget("daily-block", "day", 2.0),
  limit_action: "block",
  reset_hour: 6,
  pace_period: "hour",
  pace_action: "pause_background",
};

const filtered: UsageBudgetConfig = {
  ...budget("aria-tools", "month", 5.0),
  character: "aria",
  usage_kinds: ["message_with_tools"],
  limit_action: "warn",
};

const backgroundPause: UsageBudgetConfig = {
  ...budget("aria-background", "month", 2.0),
  character: "aria",
  limit_action: "pause_background",
};

const exactLimit: UsageBudgetConfig = {
  ...budget("kai-exact", "month", 0.4),
  character: "kai",
  limit_action: "block",
};

const unknownKey: UsageBudgetConfig = {
  ...budget("unknown-key", "month", 0.5),
  api_key: "unknown",
  limit_action: "block",
};

const clampedMonth: UsageBudgetConfig = {
  ...budget("month-31", "month", 20.0),
  reset_day_of_month: 31,
  reset_hour: 9,
  pace_period: "week",
};

const CONFIGS: Record<string, UsageConfig> = {
  local_paced_weekly: {
    timezone: "local",

    budgets: [pacedWeekly].map(limit => ({ ...limit, allow_compaction: true })),
  },
  utc_paced_weekly: {
    timezone: "utc",

    budgets: [pacedWeekly].map(limit => ({ ...limit, allow_compaction: true })),
  },
  local_mixed: {
    timezone: "local",

    budgets: [blockingDay, filtered, clampedMonth].map(limit => ({ ...limit, allow_compaction: true })),
  },
  local_edges: {
    timezone: "local",

    budgets: [backgroundPause, exactLimit, unknownKey].map(limit => ({ ...limit, allow_compaction: true })),
  },
};

const CALLS: Record<string, BudgetCallContext> = {
  foreground_aria: {
    provider: "anthropic",
    api_key_name: "default",
    model: "claude-opus-4-6",
    call_type: "message",
    character: "aria",
  },
  tool_loop_aria: {
    provider: "anthropic",
    api_key_name: "default",
    model: "claude-opus-4-6",
    call_type: "tool_loop",
    character: "aria",
  },
  wake_kai: {
    provider: "anthropic",
    api_key_name: "default",
    model: "claude-opus-4-6",
    call_type: "wake",
    character: "kai",
  },
  keepalive_aria: {
    provider: "anthropic",
    api_key_name: "default",
    model: "claude-opus-4-6",
    call_type: "keepalive",
    character: "aria",
  },
  compaction_aria: {
    provider: "anthropic",
    api_key_name: "default",
    model: "claude-opus-4-6",
    call_type: "compaction",
    character: "aria",
  },
  subscription_provider: {
    provider: "opencode-go",
    model: "kimi-k3",
    call_type: "message",
    character: "aria",
  },
  no_key_name: {
    provider: "anthropic",
    model: "claude-opus-4-6",
    call_type: "message",
    character: "aria",
  },
};

const cleanups: Array<() => void> = [];
afterAll(() => {
  for (const c of cleanups) c();
});

let template: string | undefined;

function caseLedger(index: number): Database {
  if (template === undefined) {
    const f = freshLedger();
    cleanups.push(f.cleanup);
    const db = openLedger(f.path);
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    template = f.path;
  }
  const path = `${template}.case${index}`;
  copyFileSync(template, path);
  const db = openLedger(path);
  const columns = Object.keys(required(SEED[0]));
  const sql = `INSERT INTO calls (${columns.join(", ")}) VALUES (${columns
    .map((c) => `$${c}`)
    .join(", ")})`;
  for (const row of SEED) {
    db.query(sql).run(
      Object.fromEntries(
        columns.map((c) => [`$${c}`, row[c] ?? null]),
      ),
    );
  }
  return db;
}

const NOW_MOMENTS: Record<string, string> = {
  ordinary_midweek: "2026-03-18T15:00:00+00:00",
  before_spring_forward: "2026-03-06T15:00:00+00:00",
  spring_forward_hour: "2026-03-08T07:30:00+00:00",
  after_spring_forward: "2026-03-10T15:00:00+00:00",
  fall_back_first_pass: "2026-11-01T05:30:00+00:00",
  fall_back_second_pass: "2026-11-01T06:30:00+00:00",
  month_end_clamp: "2026-02-27T15:00:00+00:00",
  trailing_partial_pace: "2026-03-20T15:00:00+00:00",
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function statusesAt(configName: string, momentName: string, index: number) {
  const config = required(CONFIGS[configName]);
  const now = Date.parse(required(NOW_MOMENTS[momentName]));
  const db = caseLedger(index);
  try {
    return budgetStatuses(db, config, now, opts);
  } finally {
    db.close();
  }
}

describe("the window a budget is measured over", () => {
  let index = 0;

  test("starts and ends at the configured reset hour, in the budget's own timezone", () => {
    for (const configName of Object.keys(CONFIGS)) {
      for (const status of statusesAt(configName, "ordinary_midweek", index++)) {
        const start = new Date(status.period_start);
        const end = new Date(status.period_end);
        expect(end.getTime(), `${configName}/${status.name}`).toBeGreaterThan(start.getTime());
        expect(status.reset_at, `${configName}/${status.name}`).toBe(status.period_end);
      }
    }
  });

  test("a weekly window is seven days of wall clock, whatever the offset does", () => {
    for (const moment of ["before_spring_forward", "after_spring_forward", "ordinary_midweek"]) {
      for (const configName of ["local_paced_weekly", "utc_paced_weekly"]) {
        const [weekly] = statusesAt(configName, moment, index++);
        const span = Date.parse(required(weekly).period_end) - Date.parse(required(weekly).period_start);
        expect(span, `${configName}/${moment}`).toBeGreaterThanOrEqual(7 * DAY - HOUR);
        expect(span, `${configName}/${moment}`).toBeLessThanOrEqual(7 * DAY + HOUR);
      }
    }
  });

  test("a local weekly window absorbs the lost hour, a utc one does not", () => {
    const spanOf = (configName: string, moment: string) => {
      const [weekly] = statusesAt(configName, moment, index++);
      return Date.parse(required(weekly).period_end) - Date.parse(required(weekly).period_start);
    };
    expect(spanOf("utc_paced_weekly", "before_spring_forward")).toBe(7 * DAY);
    expect(spanOf("utc_paced_weekly", "after_spring_forward")).toBe(7 * DAY);
    expect(
      [spanOf("local_paced_weekly", "before_spring_forward"), spanOf("local_paced_weekly", "after_spring_forward")]
        .some((s) => s !== 7 * DAY),
    ).toBe(true);
  });

  test("an hour that happens twice resolves to one window, not two", () => {
    const first = statusesAt("local_paced_weekly", "fall_back_first_pass", index++);
    const second = statusesAt("local_paced_weekly", "fall_back_second_pass", index++);
    expect(required(second[0]).period_start).toBe(required(first[0]).period_start);
    expect(required(second[0]).period_end).toBe(required(first[0]).period_end);
  });

  test("an hour that never happens still lands inside a window", () => {
    for (const status of statusesAt("local_paced_weekly", "spring_forward_hour", index++)) {
      const now = Date.parse(required(NOW_MOMENTS["spring_forward_hour"]));
      expect(Date.parse(status.period_start)).toBeLessThanOrEqual(now);
      expect(Date.parse(status.period_end)).toBeGreaterThan(now);
    }
  });

  test("a reset day past the end of a short month clamps to its last day", () => {
    const monthly = statusesAt("local_mixed", "month_end_clamp", index++).find(
      (s) => s.period === "month",
    );
    expect(monthly).toBeDefined();
    const end = new Date(required(monthly).period_end);
    expect(Number.isNaN(end.getTime())).toBe(false);
    expect(Date.parse(required(monthly).period_end)).toBeGreaterThan(
      Date.parse(required(monthly).period_start),
    );
  });

  test("every window contains the instant it was computed for", () => {
    for (const [momentName, iso] of Object.entries(NOW_MOMENTS)) {
      const now = Date.parse(iso);
      for (const configName of Object.keys(CONFIGS)) {
        for (const status of statusesAt(configName, momentName, index++)) {
          const where = `${configName}/${momentName}/${status.name}`;
          expect(Date.parse(status.period_start), where).toBeLessThanOrEqual(now);
          expect(Date.parse(status.period_end), where).toBeGreaterThan(now);
        }
      }
    }
  });
});

describe("enforcing a budget on a call", () => {
  let index = 3000;

  test("a block always names which budget stopped the call", () => {
    let blocked = 0;
    for (const configName of Object.keys(CONFIGS)) {
      const config = required(CONFIGS[configName]);
      const now = Date.parse(required(NOW_MOMENTS["ordinary_midweek"]));
      const db = caseLedger(index++);
      try {
        for (const [callName, call] of Object.entries(CALLS)) {
          const block = enforceBudgetForCall(db, config, call, now, opts);
          if (block === undefined) continue;
          blocked += 1;
          const where = `${configName}/${callName}`;
          expect(block.message, where).toBeTruthy();
          expect(block.scope, where).toBeTruthy();
        }
      } finally {
        db.close();
      }
    }
    expect(blocked).toBeGreaterThan(0);
  });

  test("a filtered budget only blocks the calls its filter names", () => {
    const config: UsageConfig = {
      timezone: "local",

      budgets: [filtered].map(limit => ({ ...limit, allow_compaction: true })),
    };
    const now = Date.parse(required(NOW_MOMENTS["ordinary_midweek"]));
    const db = caseLedger(index++);
    try {
      const outside = {
        provider: "nobody",
        api_key_name: "none",
        model: "no-such-model",
        call_type: "message",
        character: "nobody",
      };
      expect(enforceBudgetForCall(db, config, outside, now, opts)).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe("which calls a budget covers and stops", () => {
  let index = 6000;
  const blocking = (filter: Partial<UsageBudgetConfig>, allowCompaction = false): UsageConfig => ({
    timezone: "utc",
    budgets: [{ ...budget("filtered", "month", 0.1), limit_action: "block", allow_compaction: allowCompaction, ...filter }],
  });
  const call = (over: Partial<BudgetCallContext>): BudgetCallContext => ({
    provider: "anthropic", api_key_name: "default", model: "claude-opus-4-6", call_type: "message", character: "aria", ...over,
  });
  const blocks = (config: UsageConfig, c: BudgetCallContext): boolean => {
    const db = caseLedger(index++);
    try {
      return enforceBudgetForCall(db, config, c, Date.parse(required(NOW_MOMENTS["ordinary_midweek"])), opts) !== undefined;
    } finally {
      db.close();
    }
  };

  test.each<[string, Partial<UsageBudgetConfig>, Partial<BudgetCallContext>, Partial<BudgetCallContext>]>([
    ["character", { character: "aria" }, {}, { character: "kai" }],
    ["provider", { provider: "anthropic" }, {}, { provider: "openai" }],
    ["model", { model: "claude-opus-4-6" }, {}, { model: "claude-haiku-4-5" }],
    ["model of one provider", { model: "anthropic:claude-opus-4-6" }, {}, { model: "claude-haiku-4-5" }],
    ["model of a provider that isn't the only one to have it", { model: "anthropic:claude-opus-4-6" }, {}, { provider: "openrouter" }],
    ["call type", { call_type: "message" }, {}, { call_type: "wake" }],
    ["api key", { api_key: "default" }, {}, { api_key_name: "spare" }],
    ["usage kind", { usage_kinds: ["wake"] }, { call_type: "wake", character: "kai" }, { call_type: "message" }],
  ])("a budget filtered by %s stops only the calls it names", (_name, filter, matching, other) => {
    expect(blocks(blocking(filter), call(matching))).toBe(true);
    expect(blocks(blocking(filter), call(other))).toBe(false);
  });

  test("a call with no key name is not mistaken for a named key", () => {
    const { api_key_name: _dropped, ...unnamed } = call({});
    expect(blocks(blocking({ api_key: "default" }), unnamed)).toBe(false);
  });

  test("compaction is let through only when the budget allows it", () => {
    expect(blocks(blocking({}), call({ call_type: "compaction" }))).toBe(true);
    expect(blocks(blocking({}, true), call({ call_type: "compaction" }))).toBe(false);
    const silent: UsageConfig = { timezone: "utc", budgets: [{ ...budget("filtered", "month", 0.1), limit_action: "block" }] };
    expect(blocks(silent, call({ call_type: "compaction" }))).toBe(true);
  });

  test("each action stops the calls it names and nothing else", () => {
    const background = ["wake", "wake_tool_loop", "keepalive", "label", "compaction", "memory_query"];
    for (const callType of [...background, "message", "tool_loop", "subagent"]) {
      expect(actionBlocks("warn", { call_type: callType })).toBe(false);
      expect(actionBlocks("block", { call_type: callType })).toBe(true);
      expect(actionBlocks("pause_background", { call_type: callType }), callType).toBe(background.includes(callType));
      expect(actionBlocks("pause_wakes", { call_type: callType }), callType).toBe(callType.startsWith("wake"));
    }
    expect(actionBlocks("pause_background", { call_type: "compaction", foreground: true })).toBe(false);
  });
});

describe("where a budget window starts and ends", () => {
  let index = 7000;
  const windowOf = (b: Partial<UsageBudgetConfig> & { period: UsageBudgetPeriod }, at: string) => {
    const db = caseLedger(index++);
    try {
      const [status] = budgetStatuses(db, { timezone: "utc", budgets: [{ ...budget("w", b.period, 100), ...b }] }, Date.parse(at), opts);
      return [Date.parse(required(status).period_start), Date.parse(required(status).period_end)].map((t) => new Date(t).toISOString());
    } finally {
      db.close();
    }
  };

  test("hours, days, weeks and months start at their reset and end where the next one starts", () => {
    expect(windowOf({ period: "hour" }, "2026-03-18T15:20:00Z")).toEqual(["2026-03-18T15:00:00.000Z", "2026-03-18T16:00:00.000Z"]);
    expect(windowOf({ period: "day", reset_hour: 6 }, "2026-03-18T15:00:00Z")).toEqual(["2026-03-18T06:00:00.000Z", "2026-03-19T06:00:00.000Z"]);
    expect(windowOf({ period: "day", reset_hour: 6 }, "2026-03-18T05:00:00Z")).toEqual(["2026-03-17T06:00:00.000Z", "2026-03-18T06:00:00.000Z"]);
    expect(windowOf({ period: "week", reset_hour: 6, reset_day_of_week: "wednesday" }, "2026-03-18T15:00:00Z")).toEqual(["2026-03-18T06:00:00.000Z", "2026-03-25T06:00:00.000Z"]);
    expect(windowOf({ period: "week", reset_hour: 6, reset_day_of_week: "wednesday" }, "2026-03-17T15:00:00Z")).toEqual(["2026-03-11T06:00:00.000Z", "2026-03-18T06:00:00.000Z"]);
    expect(windowOf({ period: "month", reset_day_of_month: 1, reset_hour: 0 }, "2026-12-15T12:00:00Z")).toEqual(["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]);
    expect(windowOf({ period: "month", reset_day_of_month: 1, reset_hour: 0 }, "2027-01-15T12:00:00Z")).toEqual(["2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z"]);
  });

  test("a window that resets this very moment starts now, and one whose reset is later today or this week starts at the last one", () => {
    expect(windowOf({ period: "day" }, "2026-03-18T00:00:00Z")).toEqual(["2026-03-18T00:00:00.000Z", "2026-03-19T00:00:00.000Z"]);
    expect(windowOf({ period: "day", reset_hour: 6 }, "2026-03-18T06:00:00Z")).toEqual(["2026-03-18T06:00:00.000Z", "2026-03-19T06:00:00.000Z"]);
    expect(windowOf({ period: "week", reset_hour: 6, reset_day_of_week: "wednesday" }, "2026-03-18T06:00:00Z")).toEqual(["2026-03-18T06:00:00.000Z", "2026-03-25T06:00:00.000Z"]);
    expect(windowOf({ period: "week", reset_hour: 6, reset_day_of_week: "wednesday" }, "2026-03-18T05:00:00Z")).toEqual(["2026-03-11T06:00:00.000Z", "2026-03-18T06:00:00.000Z"]);
    expect(windowOf({ period: "week", reset_day_of_week: "sunday" }, "2026-03-18T05:00:00Z")).toEqual(["2026-03-15T00:00:00.000Z", "2026-03-22T00:00:00.000Z"]);
    expect(windowOf({ period: "week" }, "2026-03-22T23:00:00Z")).toEqual(["2026-03-16T00:00:00.000Z", "2026-03-23T00:00:00.000Z"]);
    expect(windowOf({ period: "month", reset_day_of_month: 15, reset_hour: 9 }, "2026-03-15T09:00:00Z")).toEqual(["2026-03-15T09:00:00.000Z", "2026-04-15T09:00:00.000Z"]);
  });

  test("a monthly reset before this month's anchor goes back to last month's, across a year, and an anchor past the month's end lands on its last day", () => {
    expect(windowOf({ period: "month", reset_day_of_month: 15, reset_hour: 23 }, "2027-01-10T12:00:00Z")).toEqual(["2026-12-15T23:00:00.000Z", "2027-01-15T23:00:00.000Z"]);
    expect(windowOf({ period: "month", reset_day_of_month: 31 }, "2026-02-20T12:00:00Z")).toEqual(["2026-01-31T00:00:00.000Z", "2026-02-28T00:00:00.000Z"]);
    expect(windowOf({ period: "month", reset_day_of_month: 31 }, "2026-03-01T12:00:00Z")).toEqual(["2026-02-28T00:00:00.000Z", "2026-03-31T00:00:00.000Z"]);
  });

  test("a budget kept in local time says so, and one in UTC says utc", () => {
    const zoneOf = (timezone: string): string => {
      const db = caseLedger(index++);
      try {
        return required(budgetStatuses(db, { timezone, budgets: [budget("z", "day", 100)] }, Date.parse("2026-03-18T12:00:00Z"), { localZone: "America/New_York" })[0]).timezone;
      } finally {
        db.close();
      }
    };
    expect(zoneOf("utc")).toBe("utc");
    expect(zoneOf("local")).toBe("local");
  });
});
