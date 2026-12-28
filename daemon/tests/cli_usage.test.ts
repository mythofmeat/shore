import { afterEach, describe, expect, test } from "bun:test";

import { ROOT } from "../src/cli/commands.ts";
import { candidates, daemonLookup } from "../src/cli/completion.ts";
import type { Screen } from "../src/cli/drawing.ts";
import { anomaliesView, breakdownView, budgetsView, cacheView, limitsView, summaryView } from "../src/cli/usage.ts";
import { captured } from "./support/cli.ts";
import { output, standIn, type Call, type StandIn } from "./support/cli_stand_in.ts";

const running: StandIn[] = [];
const PLAIN: Screen = { coloured: false, decorated: false, width: 80 };
const COLOURED: Screen = { coloured: true, decorated: true, width: 80 };
const ESC = String.fromCharCode(27);
const TONES = { muted: 8, good: 10, warn: 11, bad: 9 } as const;
const UNFILTERED = { last: null, character: null, provider: null, api_key: null, model: null, call_type: null, group_by: null, budget: false, anomalies: false, export_csv: false, export_tsv: false };

afterEach(async () => {
  await Promise.all(running.splice(0).map((daemon) => daemon.stop()));
});

function answering(data: (call: Call) => unknown): StandIn {
  const daemon = standIn((call) => output(call, data(call)));
  running.push(daemon);
  return daemon;
}

function sent(daemon: StandIn): unknown[][] {
  return daemon.calls.map((call): unknown[] => [call.name, call.body]);
}

function toned(tone: keyof typeof TONES, text: string): string {
  return `${ESC}[38;5;${String(TONES[tone])}m${text}${ESC}[0m`;
}

function shown(text: string): string[] {
  return text.replace(/\n$/, "").split("\n").map((line) => line.split(/\s+/).filter((word) => word !== "").join(" ").replace(/─+$/, "").trimEnd());
}

function bar(filled: number): string {
  return "█".repeat(filled) + "░".repeat(20 - filled);
}

function spend(provider: string, model: string, calls: number, cost: number): Record<string, unknown> {
  return { provider, model, group: `${provider}/${model}`, call_count: calls, total_input: 1500, total_output: 300, total_cache_read: 0, total_cache_write: 1_000_000, total_cost: cost };
}

function summaryReport(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: "summary", period: "today", timezone: "UTC", summary: [], cache_health: [], anomaly_count_7d: 0, anomaly_counts_7d: [], cache_coverage: [],
    cost_sources: [], rate_limits: [], nanogpt_subscription: null, claude_plan_limits: null, agy_plan_limits: null, call_attempts: { pending: 0, unresolved: 0, estimated_cost_at_risk: 0 }, budgets: [], ...more,
  };
}

function budgetsShown(data: Record<string, unknown>): string[] {
  return shown(budgetsView(PLAIN, data)).filter((line) => line !== "");
}

function budgetLine(budget: Record<string, unknown>): string {
  return budgetsShown({ budgets: [{ name: "beats", period: "month", current_cost: 1, cost_limit: 4, ...budget }] })[1] ?? "";
}

function planNote(action: string): string[] {
  return budgetsShown({ budgets: [], claude_plan_limits: { subscription_type: "max", windows: [{ window: "five_hour", utilization: 0.9, limit_at: 0.8, over_limit: true, action }] } });
}

function nanoGpt(state: string): Record<string, unknown> {
  return { nanogpt_subscription: { state, weeklyInputTokens: { remaining: 60_000_000, limit: 60_000_000 } } };
}

const CACHE = {
  period: "7d",
  cache_coverage: [{ state: "hit", reason: "warm_cache", calls: 4, cache_read_tokens: 12_000, cache_write_tokens: 0 }],
  cache_health: [{ character: "ada", state: "warm", streak: 3 }, { character: "bo", state: "cold", streak: 0 }],
  anomaly_count_7d: 2,
};

const LIMITS = {
  rate_limits: [{
    host: "api.anthropic.com", resets_at: "soon",
    requests_remaining: 40, requests_limit: 50,
    input_tokens_remaining: 0, input_tokens_limit: 0,
    output_tokens_remaining: 1000, output_tokens_limit: 8000,
  }, { host: "api.openai.com", resets_at: "later", input_tokens_remaining: 5000, input_tokens_limit: 10_000 }],
};

describe("the usage summary", () => {
  test("totals the spend and says how the cache is doing", () => {
    const data = {
      period: "7d",
      summary: [spend("anthropic", "opus", 12, 1.25), spend("openrouter", "llama", 3, 0.5)],
      budgets: [], nanogpt_subscription: null, claude_plan_limits: null, agy_plan_limits: null,
      cache_health: [{ character: "ada", state: "warm" }, { character: "bo", state: "cold" }],
      anomaly_count_7d: 3,
    };
    expect(shown(summaryView(PLAIN, data))).toEqual([
      "── usage · 7d",
      "MODEL CALLS IN OUT CACHE R CACHE W COST",
      "anthropic:opus 12 1.5K 300 — 1.0M $1.25",
      "openrouter:llama 3 1.5K 300 — 1.0M $0.50",
      "total 15 3.0K 600 — 2.0M $1.75",
      "",
      "cache ada warm · bo cold",
      "anomalies 3 in the last 7d",
    ]);
  });

  test("an empty one since a budget began says nothing was recorded, and nothing more", () => {
    expect(shown(summaryView(PLAIN, { period: "budget", period_since: "last monday", summary: [], budgets: [], cache_health: [], anomaly_count_7d: 0 }))).toEqual(["── usage · since last monday", "(nothing recorded in this period)"]);
    expect(shown(summaryView(PLAIN, { period: "budget", summary: [] }))).toEqual(["── usage", "(nothing recorded in this period)"]);
    expect(shown(summaryView(PLAIN, { summary: [] }))[0]).toBe("── usage");
    expect(shown(summaryView(PLAIN, { period: 7, summary: [] }))[0]).toBe("── usage");
  });

  test("the cache line is a warning only when a character has gone cold", () => {
    expect(summaryView(COLOURED, { summary: [], cache_health: [{ character: "ada", state: "warm" }] })).toContain(toned("good", "ada warm"));
    expect(summaryView(COLOURED, { summary: [], cache_health: [{ character: "ada", state: "cold" }] })).toContain(toned("warn", "ada cold"));
    expect(summaryView(COLOURED, { summary: [], anomaly_count_7d: 1 })).toContain(toned("warn", "1 in the last 7d"));
  });

  test("a budget's meters follow the spend", () => {
    const budget = { name: "beats", period: "month", current_cost: 1, cost_limit: 4 };
    expect(shown(summaryView(PLAIN, { summary: [], budgets: [budget] })).slice(2)).toEqual(["", `month ${bar(5)} $1.00 / $4.00 25%`]);
  });

  test("a subscription in force is shown, with what is left of its week", () => {
    expect(summaryView(PLAIN, nanoGpt("active"))).toContain("NanoGPT subscription  active");
    expect(summaryView(PLAIN, nanoGpt("grace"))).toContain("NanoGPT subscription  grace");
    expect(shown(summaryView(PLAIN, nanoGpt("active"))).slice(-2)).toEqual(["NanoGPT subscription active", "weekly input 60.0M left of 60.0M"]);
    const resetting = { nanogpt_subscription: { state: "active", weeklyInputTokens: { remaining: 0, limit: 10, resetAt: "friday" } } };
    expect(shown(summaryView(PLAIN, resetting)).slice(-2)).toEqual(["NanoGPT subscription active · resets friday", "weekly input — left of 10"]);
    expect(summaryView(COLOURED, resetting)).toContain(toned("bad", "— left of 10"));
  });

  test("an inactive subscription is not shown, even if an older daemon sends one", () => {
    const printed = summaryView(PLAIN, nanoGpt("inactive"));
    expect(printed).not.toContain("NanoGPT");
    expect(printed).not.toContain("weekly input");
  });

  test("a subscription in grace is a warning, and any other state is muted", () => {
    const state = (value: string): string => summaryView(COLOURED, { summary: [], nanogpt_subscription: { state: value } });
    expect(state("active")).toContain(toned("good", "active"));
    expect(state("grace")).toContain(toned("warn", "grace"));
    expect(state("lapsed")).toContain(toned("muted", "lapsed"));
  });

  test("with Claude logins of its own the plan names the login in use, then its windows and the limits it is over", () => {
    const data = {
      summary: [],
      claude_plan_limits: {
        account: "work",
        subscription_type: "max",
        windows: [
          { window: "five_hour", percent_used: 0.5, resets_at: "soon", over_limit: false },
          { window: "seven_day", percent_used: 0.95, resets_at: null, over_limit: true, limit_at: 0.9, action: "block" },
        ],
      },
    };
    expect(shown(summaryView(PLAIN, data)).slice(2)).toEqual([
      "",
      "Claude plan using work · max",
      `5-hour ${bar(10)} resets soon 50%`,
      `weekly ${bar(19)} 95%`,
      "weekly exceeded 90% limit (blocks Claude calls)",
    ]);
  });

  test("a Claude plan without logins of its own shows its windows", () => {
    const data = {
      summary: [],
      claude_plan_limits: {
        subscription_type: "",
        windows: [
          { window: "five_hour", percent_used: 0.25, resets_at: null, over_limit: false },
          { window: "seven_day", percent_used: 0.75, resets_at: "friday", over_limit: false },
          { window: "monthly", percent_used: 0.5, over_limit: false },
        ],
      },
    };
    expect(shown(summaryView(PLAIN, data)).slice(2)).toEqual(["", "Claude plan subscription", `5-hour ${bar(5)} 25%`, `weekly ${bar(15)} resets friday 75%`, `monthly ${bar(10)} 50%`]);
    expect(shown(summaryView(PLAIN, { summary: [], claude_plan_limits: { subscription_type: "max", windows: [] } })).slice(2)).toEqual(["", "Claude plan max"]);
  });

  test("agy's plan follows Claude's, each window named by the models it covers", () => {
    const data = {
      summary: [],
      claude_plan_limits: { subscription_type: "max", windows: [] },
      agy_plan_limits: {
        updated_at: "noon",
        groups: [
          { name: "Gemini Models", windows: [{ window: "five_hour", percent_used: 0.25, resets_at: "soon", over_limit: false }, { window: "seven_day", percent_used: 0.5, resets_at: null, over_limit: false }] },
          { name: "Claude and GPT models", windows: [{ window: "seven_day", percent_used: 0, resets_at: null, over_limit: false }] },
        ],
      },
    };
    expect(shown(summaryView(PLAIN, data)).slice(2)).toEqual([
      "", "Claude plan max", "", "agy plan checked noon",
      `Gemini Models 5-hour ${bar(5)} resets soon 25%`,
      `Gemini Models weekly ${bar(10)} 50%`,
      `Claude and GPT models weekly ${bar(0)} 0%`,
    ]);
    expect(shown(summaryView(PLAIN, { summary: [], agy_plan_limits: { updated_at: "noon", account: "ada@example.com", groups: [] } })).slice(2)).toEqual(["", "agy plan using ada@example.com · checked noon"]);
  });
});

describe("usage by a dimension", () => {
  test("heads the table with it", () => {
    expect(shown(breakdownView(PLAIN, { dimension: "api_key", period: "30d", summary: [spend("anthropic", "work", 2, 0.25)] }))).toEqual([
      "── usage by api key · 30d",
      "API KEY CALLS IN OUT CACHE R CACHE W COST",
      "anthropic/work 2 1.5K 300 — 1.0M $0.25",
      "total 2 1.5K 300 — 1.0M $0.25",
    ]);
  });
});

describe("usage by reminder", () => {
  test("puts each reminder's note after its number, cut to fit", () => {
    const row = (group: string, note?: string) => ({ group, ...(note === undefined ? {} : { note }), call_count: 1, total_input: 1, total_output: 1, total_cache_read: 1, total_cache_write: 1, total_cost: 0 });
    expect(shown(breakdownView(PLAIN, { dimension: "reminder", period: "week", summary: [row("ada #3", "Water the beans"), row("ada #4", "Look whether the backup has finished, and if not why"), row("none")] })).slice(2, 5).map((line) => line.replace(/( 1){5} .*$/, ""))).toEqual([
      "ada #3 Water the beans", "ada #4 Look whether the backup has …", "none",
    ]);
  });
});

describe("the budgets view", () => {
  test("a budget says what it does at its limit", () => {
    expect(budgetLine({ action: "pause_wakes" })).toBe("beats pauses wakes at limit");
    expect(budgetLine({ action: "block" })).toBe("beats blocks at limit");
    expect(budgetLine({ action: "warn" })).toBe("beats warns at limit");
    expect(budgetLine({ action: "pause_background" })).toBe("beats pauses background work at limit");
    expect(budgetLine({ action: "stop_all" })).toBe("beats stop all at limit");
    expect(budgetLine({ action: "warn", effective_action: "block" })).toBe("beats blocks at limit");
  });

  test("a Claude plan window past its limit says what that stops", () => {
    expect(planNote("pause_wakes").at(-1)).toBe("5-hour exceeded 80% limit (pauses wakes)");
    expect(planNote("block").at(-1)).toBe("5-hour exceeded 80% limit (blocks Claude calls)");
    expect(planNote("warn").at(-1)).toBe("5-hour exceeded 80% limit (warns)");
    expect(planNote("pause_background").at(-1)).toBe("5-hour exceeded 80% limit (pauses background work)");
    expect(planNote("stop_all").at(-1)).toBe("5-hour exceeded 80% limit (stop all)");
    expect(planNote("warn")).not.toContain("(no budgets configured)");
  });

  test("an agy plan window past its limit names its models and says what that stops, and stands in for budgets", () => {
    const agy = { updated_at: "noon", groups: [{ name: "Gemini Models", windows: [{ window: "seven_day", percent_used: 1, limit_at: 1, over_limit: true, action: "block" }, { window: "five_hour", percent_used: 0.9, limit_at: 0.8, over_limit: true, action: "pause_wakes" }] }] };
    expect(budgetsShown({ budgets: [], agy_plan_limits: agy }).slice(-2)).toEqual([
      "Gemini Models weekly exceeded 100% limit (blocks agy calls)",
      "Gemini Models 5-hour exceeded 80% limit (pauses wakes)",
    ]);
    expect(budgetsShown({ budgets: [], agy_plan_limits: agy })).not.toContain("(no budgets configured)");
  });

  test("a budget shows how much of its limit and its pace is spent", () => {
    const budget = {
      name: "beats", period: "month", current_cost: 1, cost_limit: 4, action: "warn", reset_at: "the 1st",
      pace: { period: "week", current_cost: 0.5, allowance: 1, base_allowance: 0.8, rollover: 0.3, debt_adjustment: -0.1 },
    };
    expect(budgetsShown({ budgets: [budget] }).slice(1)).toEqual([
      "beats warns at limit · resets the 1st",
      `month ${bar(5)} $1.00 / $4.00 25%`,
      `week ${bar(10)} $0.50 / $1.00 50%`,
      "allowance $0.80 + $0.30 rollover - $0.10 debt",
    ]);
  });

  test("a plan comes first, set apart from the budgets, and with neither it says none are configured", () => {
    const plan = { subscription_type: "max", windows: [] };
    expect(shown(budgetsView(PLAIN, { budgets: [{ name: "beats", period: "month", action: "warn" }], claude_plan_limits: plan })).slice(1, 4)).toEqual(["Claude plan max", "", "beats warns at limit"]);
    expect(shown(budgetsView(PLAIN, { budgets: [] }))).toEqual(["── budgets", "(no budgets configured)"]);
    expect(shown(budgetsView(PLAIN, { budgets: [{ name: "a", period: "day" }, { name: "b", period: "day" }] })).filter((line) => line === "")).toHaveLength(1);
  });
});

describe("the cache view", () => {
  test("shows coverage, each character's keepalive, and the anomalies", () => {
    expect(shown(cacheView(PLAIN, CACHE))).toEqual([
      "── cache · 7d",
      "SERVED WHY CALLS READ WRITE",
      "hit warm cache 4 12.0K —",
      "",
      "keepalive status by character",
      "ada warm · 3 consecutive",
      "bo cold",
      "",
      "2 anomalies in the last 7d",
    ]);
    expect(shown(cacheView(PLAIN, { cache_coverage: [], cache_health: [], anomaly_count_7d: 0 }))).toEqual(["── cache", "(no calls in this period)"]);
    expect(shown(cacheView(PLAIN, { cache_coverage: [], cache_health: [{ character: "ada", state: "warm", streak: 1 }], anomaly_count_7d: 1 })).slice(2)).toEqual(["", "keepalive status by character", "ada warm · 1 consecutive", "", "1 anomalies in the last 7d"]);
    const tones = cacheView(COLOURED, CACHE);
    expect(tones).toContain(toned("good", "warm · 3 consecutive"));
    expect(tones).toContain(toned("warn", "cold"));
  });
});

describe("the anomalies view", () => {
  test("lists each one, or says there are none", () => {
    const data = { period: "7d", anomalies: [{ ts: "yesterday", character: "ada", model: "opus", anomaly: "cache_miss", cache_read_tokens: 0, cache_write_tokens: 9000 }] };
    expect(shown(anomaliesView(PLAIN, data))).toEqual(["── cache anomalies · 7d", "WHEN CHARACTER MODEL ANOMALY READ WRITE", "yesterday ada opus cache miss — 9.0K"]);
    expect(shown(anomaliesView(PLAIN, { anomalies: [] }))).toEqual(["── cache anomalies", "(no anomalies in this period)"]);
  });
});

describe("the provider limits view", () => {
  test("shows what is left of each limit the provider reported", () => {
    expect(shown(limitsView(PLAIN, LIMITS))).toEqual(["── provider limits", "api.anthropic.com resets soon", "requests 40 left of 50", "output 1.0K left of 8.0K", "", "api.openai.com resets later", "input 5.0K left of 10.0K"]);
    expect(shown(limitsView(PLAIN, { rate_limits: [] }))).toEqual(["── provider limits", "(no provider rate limits reported yet)"]);
    const tones = limitsView(COLOURED, LIMITS);
    expect(tones).toContain(toned("good", "40 left of 50"));
    expect(tones).toContain(toned("warn", "1.0K left of 8.0K"));
  });
});

describe("running shore usage", () => {
  test("usage export prints the daemon's CSV rows as they are", async () => {
    const daemon = answering(() => ({ mode: "csv", data: "ts,model,cost\n2026-11-20,opus,1.25\n" }));
    const ran = await daemon.run(["usage", "export"]);
    expect(ran).toEqual({ code: 0, stdout: "ts,model,cost\n2026-11-20,opus,1.25\n", stderr: "" });
    expect(sent(daemon)).toEqual([["usage", { ...UNFILTERED, export_csv: true }]]);
  });

  test("each command line asks the daemon for what it shows", async () => {
    const daemon = answering(() => ({ mode: "tsv", data: "" }));
    const cases: readonly (readonly [readonly string[], Record<string, unknown>])[] = [
      [["usage"], {}],
      [["usage", "--call-type", "message"], { call_type: "message" }],
      [["-c", "ada", "usage"], { character: "ada" }],
      [["usage", "export"], { export_csv: true }],
      [["usage", "export", "--tsv"], { export_tsv: true }],
      [["usage", "by", "model"], { group_by: "model" }],
      [["usage", "by", "cost-source"], { group_by: "cost_source" }],
      [["usage", "by", "reminder"], { group_by: "reminder" }],
      [["usage", "budgets"], { budget: true }],
      [["usage", "anomalies"], { anomalies: true }],
      [["usage", "cache"], {}],
      [["usage", "limits"], {}],
      [["usage", "anomalies", "--call-type", "wake"], { anomalies: true, call_type: "wake" }],
      [["usage", "--last", "7d", "by", "api-key", "--provider", "anthropic", "--api-key", "work", "--model", "opus"], { last: "7d", group_by: "api_key", provider: "anthropic", api_key: "work", model: "opus" }],
    ];
    for (const [argv] of cases) expect((await daemon.run(argv)).code).toBe(0);
    expect(sent(daemon)).toEqual(cases.map(([, args]) => ["usage", { ...UNFILTERED, ...args }]));
  });

  test("the character comes from SHORE_CHARACTER as well as --character", async () => {
    const daemon = answering(() => ({ mode: "csv", data: "" }));
    await daemon.run(["usage"], undefined, { SHORE_CHARACTER: "ada" });
    expect(sent(daemon)).toEqual([["usage", { ...UNFILTERED, character: "ada" }]]);
  });

  test("each view draws the report it asked for", async () => {
    const daemon = answering((call) => {
      const args = call.body;
      if (args["group_by"] !== null) return { mode: "summary_by", dimension: args["group_by"], period: "today", summary: [] };
      if (args["budget"] === true) return { mode: "budget", timezone: "UTC", budgets: [], call_attempts: { pending: 0, unresolved: 0, estimated_cost_at_risk: 0 } };
      if (args["anomalies"] === true) return { mode: "anomalies", period: "7d", anomalies: [] };
      return summaryReport(CACHE);
    });
    const first = async (argv: readonly string[]): Promise<string | undefined> => shown((await daemon.run(argv)).stdout)[0];
    expect(await first(["usage"])).toBe("── usage · 7d");
    expect(await first(["usage", "by", "kind"])).toBe("── usage by kind · today");
    expect(await first(["usage", "budgets"])).toBe("── budgets");
    expect(await first(["usage", "cache"])).toBe("── cache · 7d");
    expect(await first(["usage", "anomalies"])).toBe("── cache anomalies · 7d");
    expect(await first(["usage", "limits"])).toBe("── provider limits");
  });

  test("the help says which period each view covers when none is asked for", async () => {
    const daemon = answering(() => ({}));
    const defaults = async (argv: readonly string[]) => /--last <PERIOD>[^(]*\(default: ([^)]*)\)/.exec(shown((await daemon.run([...argv, "--help"])).stdout).join(" "))?.[1];
    const window = "budget window if set, otherwise today";
    for (const [argv, covered] of [[["usage"], window], [["usage", "by"], window], [["usage", "cache"], window], [["usage", "export"], window], [["usage", "anomalies"], "7d"]] as const) {
      expect([argv, await defaults(argv)]).toEqual([argv, covered]);
    }
  });

  test("--json prints the report as the daemon sent it, from any view", async () => {
    const report = summaryReport({ period: "7d" });
    const daemon = answering(() => report);
    const ran = await daemon.run(["usage", "cache", "--json"]);
    expect([ran.code, JSON.parse(ran.stdout)]).toEqual([0, report]);
  });

  test("an unknown dimension is refused before anything is asked", async () => {
    const daemon = answering(() => summaryReport());
    const ran = await daemon.run(["usage", "by", "colour"]);
    expect(ran.code).toBe(2);
    expect(ran.stderr).toContain("invalid value 'colour' for '<DIMENSION>'\n  [possible values: model, provider, call-type, kind, api-key, cost-source, reminder]");
    expect(daemon.calls).toEqual([]);
  });
});

describe("completing usage command lines", () => {
  test("the daemon's recorded spending supplies the providers, keys, models and call types", async () => {
    const groups: Readonly<Record<string, readonly string[]>> = {
      model: ["anthropic opus", "openrouter opus", "anthropic sonnet", "unnamed"],
      api_key: ["anthropic default"],
      provider: ["my provider", "anthropic", "anthropic"],
      call_type: ["message", "tool loop"],
    };
    const daemon = answering((call) => {
      const dimension = String(call.body["group_by"]);
      return { mode: "summary_by", dimension, period: "all", summary: (groups[dimension] ?? []).map((group) => ({ group, call_count: 1, total_input: 0, total_output: 0, total_cache_read: 0, total_cache_write: 0, total_cost: 0 })) };
    });
    const lookup = daemonLookup(captured(daemon.env));
    const none = { given: new Map<string, string>() };
    expect(await lookup("usage-models", none)).toEqual([{ value: "opus", help: "anthropic" }, { value: "sonnet", help: "anthropic" }, { value: "unnamed" }]);
    expect(await lookup("usage-api-keys", none)).toEqual([{ value: "default", help: "anthropic" }]);
    expect(await lookup("usage-providers", none)).toEqual([{ value: "my provider" }, { value: "anthropic" }]);
    expect(await lookup("call-types", none)).toEqual([{ value: "message" }, { value: "tool loop" }]);
    expect(sent(daemon).map(([, args]) => args)).toEqual(["model", "api_key", "provider", "call_type"].map((group_by) => ({ last: "all", group_by })));
  });

  test("a daemon that answers with another report offers nothing", async () => {
    const daemon = answering(() => summaryReport());
    expect(await daemonLookup(captured(daemon.env))("usage-models", { given: new Map() })).toEqual([]);
  });

  test("each position offers the values it accepts", async () => {
    const offered = async (input: string): Promise<string[]> => {
      const parts = input.split(" ");
      const current = parts.pop() ?? "";
      return (await candidates(ROOT, parts.filter((word) => word !== ""), current, async (completes) => [{ value: completes }])).map((candidate) => candidate.value);
    };
    expect(await offered("usage ")).toEqual(["by", "budgets", "cache", "anomalies", "limits", "export"]);
    expect(await offered("usage --last ")).toEqual(["today", "week", "month", "all"]);
    expect(await offered("usage --provider ")).toEqual(["usage-providers"]);
    expect(await offered("usage --api-key ")).toEqual(["usage-api-keys"]);
    expect(await offered("usage --model ")).toEqual(["usage-models"]);
    expect(await offered("usage --call-type ")).toEqual(["call-types"]);
    expect(await offered("usage by ")).toEqual(["model", "provider", "call-type", "kind", "api-key", "cost-source", "reminder"]);
    expect(await offered("usage cache --last ")).toEqual(["today", "week", "month", "all"]);
  });
});
