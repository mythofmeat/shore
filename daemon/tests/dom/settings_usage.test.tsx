import { describe, expect, spyOn, test } from "bun:test";

import { HOLD, useApp } from "./app.ts";
import { acting, button, click, mount, type } from "./dom.ts";

const app = useApp();

const DAY = "2026-11-10T00:00:00Z";
const settle = async () => { await acting(() => Bun.sleep(5)); };
const level = { status: "ok", action: "warn", effective_action: "warn", warning_thresholds: [], crossed_warn_at: [], over_limit: false };
const pace = (percent: number) => ({ ...level, period: "day", window_start: DAY, window_end: DAY, allowance: 1, base_allowance: 1, rollover: 0, debt_adjustment: 0, current_cost: 0.5, remaining: 0.5, percent_used: percent, periods_remaining: 3 });
const budget = (name: string, extra: Record<string, unknown> = {}) => ({
  ...level, name, period: "day", period_start: DAY, period_end: DAY, reset_at: DAY, timezone: "UTC", current_cost: 0.5, cost_limit: 2, percent_used: 0.25,
  compaction_allowed_over_budget: true, filters: { character: null, provider: null, api_key: null, model: null, call_type: null, usage_kind: [] }, ...extra,
});
const limit = (window: string, extra: Record<string, unknown> = {}) => ({ ...level, window, percent_used: 0.42, resets_at: DAY, limit_at: 0.9, ...extra });
const account = (name: string, extra: Record<string, unknown> = {}) => ({ name, in_use: false, state: "ok", detail: "fine", email: null, subscription_type: null, windows: [], ...extra });
const plans = (windows: unknown[], accounts: unknown[] = []) => ({ updated_at: DAY, subscription_type: "max", windows, accounts });
const attempts = (pending: number, unresolved: number) => ({ pending, unresolved, estimated_cost_at_risk: 0.25 });
const summary = (extra: Record<string, unknown> = {}) => ({
  mode: "summary", period: "day", timezone: "UTC", summary: [], cache_health: [], anomaly_count_7d: 0, anomaly_counts_7d: [], cache_coverage: [], cost_sources: [], rate_limits: [],
  nanogpt_subscription: null, claude_plan_limits: null, agy_plan_limits: null, call_attempts: attempts(0, 0), budgets: [], ...extra,
});
const totals = { call_count: 1234, total_input: 1, total_output: 2, total_cache_read: 3, total_cache_write: 4, total_cost: 0.5 };

function serve(reports: { summary?: () => unknown; grouped?: (args: Record<string, unknown>) => unknown; anomalies?: () => unknown; exported?: (args: Record<string, unknown>) => unknown } = {}) {
  app.answer((request) => {
    if (request["name"] !== "usage") return undefined;
    const args = request["args"] as Record<string, unknown>;
    if (args["export_csv"] === true || args["export_tsv"] === true) return reports.exported?.(args) ?? HOLD;
    if (args["anomalies"] === true) return reports.anomalies?.() ?? HOLD;
    if (args["group_by"] !== undefined) return reports.grouped?.(args) ?? { mode: "summary_by", dimension: args["group_by"], period: "day", summary: [] };
    return reports.summary?.() ?? summary();
  });
}

async function page() {
  const { UsagePage } = await import("../../src/browser/settings/Usage.tsx");
  const view = await mount(<UsagePage state={app.state().workspace.getSnapshot()} />);
  await settle();
  const section = (title: string) => [...view.host.querySelectorAll(".settings-section")].find((each) => each.querySelector("h2")?.textContent === title);
  return {
    ...view,
    section,
    titles: () => [...view.host.querySelectorAll(".settings-section h2")].map((title) => title.textContent),
    lines: () => [...(section("Anomalies & warnings")?.querySelectorAll(".diagnosis p") ?? [])].map((line) => line.textContent),
    stats: () => [...view.host.querySelectorAll(".usage-totals .stat")].map((stat) => [stat.querySelector(".stat-label")?.textContent, stat.querySelector(".stat-value")?.textContent]),
    options: (label: string) => [...view.host.querySelectorAll(`select[aria-label='${label}'] option`)].map((option) => [option.getAttribute("value"), option.textContent]),
  };
}

async function formats() {
  const { formatCost, formatTime } = await import("../../src/browser/settings/shared.tsx");
  return { cost: formatCost, time: formatTime };
}

const table = (root: ParentNode | undefined) => ({
  head: [...(root?.querySelectorAll("thead th") ?? [])].map((cell) => [cell.textContent, cell.className]),
  rows: [...(root?.querySelectorAll("tbody tr") ?? [])].map((row) => [...row.querySelectorAll("td")].map((cell) => [cell.textContent, cell.className])),
  empty: root?.querySelector(".table-wrap .settings-empty")?.textContent ?? null,
});
const bars = (root: ParentNode | undefined) => [...(root?.querySelectorAll(".budgets .budget") ?? [])].map((item) => ({
  head: [...item.querySelectorAll(".budget-head > span")].map((part) => part.textContent),
  tracks: [...item.querySelectorAll("[role=progressbar]")].map((track) => [track.className, track.getAttribute("aria-label"), track.getAttribute("aria-valuemin"), track.getAttribute("aria-valuemax"), track.getAttribute("aria-valuenow"), track.querySelector("span")?.style.width, track.getAttribute("title")]),
  notes: [...item.querySelectorAll(".setting-description")].map((note) => note.textContent),
}));
const usageArgs = (since: number) => app.sent(since).filter((request) => request["name"] === "usage").map((request) => request["args"]);

describe("the usage page", () => {
  test("the limits come first, each budget, plan limit and account with how much of it is used, whatever the period", async () => {
    const format = await formats();
    serve({ summary: () => summary({
      budgets: [budget("daily", { percent_used: 1.006, current_cost: 2.012, over_limit: true, effective_action: "block", status: "over_limit", pace: pace(0.5) }), budget("tiny", { percent_used: 0.004 })],
      claude_plan_limits: plans([limit("five_hour", { percent_used: 1.2, over_limit: true, action: "pause_background", status: "over_limit" }), limit("seven_day", { percent_used: 0.004, resets_at: null })], [
        account("work", { in_use: true, email: "a@b.c", subscription_type: "max", state: "limited", detail: "5-hour window full", login_command: "claude login",
          windows: [{ window: "five_hour", percent_used: 1.5, resets_at: DAY }, { window: "seven_day", percent_used: 0.004, resets_at: null }] }),
        account("home", { email: "home", state: "unknown", detail: "never checked", windows: [{ window: "seven_day", percent_used: 0.25, resets_at: null }] }),
      ]),
    }) });
    const view = await page();
    expect(view.host.querySelector(":scope > .settings-description")?.textContent).toBe("Model spending and limit status recorded by the daemon.");
    expect(view.titles()).toEqual(["Limits", "Spending", "Anomalies & warnings", "Chat header"]);
    expect(view.section("Limits")?.querySelector(".settings-description")?.textContent).toBe("Current usage against configured limits. Each limit uses its own rolling window regardless of the period selected below.");
    const resets = format.time(DAY);
    const track = (name: string, valueNow: string, width: string, kind = "ok", title: string | null = null) => [`budget-track ${kind}`, name, "0", "100", valueNow, width, title];
    expect(bars(view.section("Limits"))).toEqual([
      { head: ["Claude 5-hour limit", "120% used"], tracks: [track("Claude 5-hour limit", "100", "100%", "over_limit")], notes: [`resets ${resets} · exceeded 90% threshold (pauses background work)`] },
      { head: ["Claude weekly limit", "0% used"], tracks: [track("Claude weekly limit", "0", "0.4%")], notes: ["no reset reported"] },
      { head: ["work (in use)", "a@b.c · max"], tracks: [track("work Claude 5-hour limit", "100", "100%", "over_limit", `Claude 5-hour limit: 100%, resets ${resets}`), track("work Claude weekly limit", "0", "0.4%", "over_limit", "Claude weekly limit: 0%")], notes: ["at limit: 5-hour window full", "Sign in with claude login"] },
      { head: ["home", ""], tracks: [track("home Claude weekly limit", "25", "25%", "ok", "Claude weekly limit: 25%")], notes: ["unchecked: never checked"] },
      { head: ["daily", `${format.cost(2.012)} of ${format.cost(2)}`], tracks: [track("daily budget", "100", "100%", "over_limit")], notes: [`101% used · day · resets ${resets} · over limit (block) · pace 50%`] },
      { head: ["tiny", `${format.cost(0.5)} of ${format.cost(2)}`], tracks: [track("tiny budget", "0", "0.4%")], notes: [`0% used · day · resets ${resets}`] },
    ]);
    expect(view.section("Limits")?.querySelector(".settings-empty") === null).toBe(true);
  });

  test("agy's limits follow Claude's, each window named by the models it covers, and one past its limit says what it stops", async () => {
    const format = await formats();
    serve({ summary: () => summary({
      claude_plan_limits: plans([limit("five_hour", { percent_used: 1, over_limit: true, action: "block", status: "over_limit" })]),
      agy_plan_limits: { updated_at: DAY, groups: [
        { name: "Gemini Models", windows: [limit("five_hour", { percent_used: 0.25 }), limit("seven_day", { percent_used: 1, over_limit: true, action: "block", status: "over_limit" })] },
        { name: "Claude and GPT models", windows: [limit("seven_day", { percent_used: 0, resets_at: null })] },
      ] },
    }) });
    const view = await page();
    const resets = format.time(DAY);
    expect(bars(view.section("Limits")).map((bar) => [...bar.head, ...bar.notes])).toEqual([
      ["Claude 5-hour limit", "100% used", `resets ${resets} · exceeded 90% threshold (blocks Claude calls)`],
      ["agy Gemini Models 5-hour limit", "25% used", `resets ${resets}`],
      ["agy Gemini Models weekly limit", "100% used", `resets ${resets} · exceeded 90% threshold (blocks agy calls)`],
      ["agy Claude and GPT models weekly limit", "0% used", "no reset reported"],
    ]);
    expect(view.section("Limits")?.textContent).not.toContain("login in use");
    await view.unmount();
  });

  test("with several agy logins the page says whose limits these are", async () => {
    serve({ summary: () => summary({ agy_plan_limits: { updated_at: DAY, account: "ada@example.com", groups: [{ name: "Gemini Models", windows: [limit("seven_day")] }] } }) });
    const view = await page();
    expect([...view.section("Limits")?.querySelectorAll(".budgets > *") ?? []].map((item) => item.querySelector(".setting-label")?.textContent ?? item.textContent)).toEqual(["agy Gemini Models weekly limit", "agy login in use: ada@example.com"]);
  });

  test("with no limits set the page says how to set one, and a plan limit or a budget alone shows on its own", async () => {
    const answers = [summary(), summary({ claude_plan_limits: plans([limit("seven_day")]) }), summary({ agy_plan_limits: { updated_at: DAY, groups: [{ name: "Gemini Models", windows: [limit("seven_day")] }] } }), summary({ budgets: [budget("daily")] })];
    for (const [heads, empty] of [[[], "No spending limits configured. Add a [[budgets]] section in configuration to cap spending."], [["Claude weekly limit"], null], [["agy Gemini Models weekly limit"], null], [["daily"], null]] as const) {
      const next = answers.shift();
      serve({ summary: () => next });
      const view = await page();
      expect([bars(view.section("Limits")).map((bar) => bar.head[0]), view.section("Limits")?.querySelector(".settings-empty")?.textContent ?? null]).toEqual([[...heads], empty]);
      await view.unmount();
    }
  });

  test("spending adds up the period's cost and calls, says when the period began, and splits them as chosen", async () => {
    const format = await formats();
    serve({
      summary: () => summary({ summary: [{ provider: "anthropic", model: "opus", ...totals }, { provider: "openai", model: "gpt", ...totals, call_count: 6, total_cost: 0.25 }], period_since: DAY, timezone: "Europe/London" }),
      grouped: (args) => ({ mode: "summary_by", dimension: args["group_by"], period: "day", summary: args["group_by"] === "model" ? [{ group: "anthropic opus", ...totals }] : [] }),
    });
    const view = await page();
    expect(view.stats()).toEqual([["Spent", format.cost(0.75)], ["Calls", (1240).toLocaleString()]]);
    expect(view.section("Spending")?.querySelector(":scope > .settings-description")?.textContent).toBe(`Since ${format.time(DAY)} (Europe/London time).`);
    const number = "number";
    expect(table(view.section("Spending"))).toEqual({
      head: [["Model", ""], ["Calls", number], ["Cost", number], ["Input", number], ["Output", number], ["Cache read", number], ["Cache write", number]],
      rows: [[["anthropic opus", ""], [(1234).toLocaleString(), number], [format.cost(0.5), number], ["1", number], ["2", number], ["3", number], ["4", number]]],
      empty: null,
    });
    expect(view.options("Group by")).toEqual([
      ["model", "By model"], ["provider", "By provider"], ["call_type", "By call type"], ["kind", "By call kind"], ["api_key", "By API key"], ["cost_source", "By pricing source"],
    ]);
    await type(view.host.querySelector("select[aria-label='Group by']"), "cost_source");
    await settle();
    const split = table(view.section("Spending"));
    expect([split.head[0], split.rows, split.empty]).toEqual([["Pricing source", ""], [], "No usage recorded for this period."]);
    const quiet = await (async () => { await view.unmount(); serve(); return await page(); })();
    expect([quiet.stats(), quiet.section("Spending")?.querySelector(":scope > .settings-description") === null]).toEqual([[["Spent", format.cost(0)], ["Calls", "0"]], true]);
  });

  test("the period starts at the budget window when there is one, and otherwise at today, without saying today twice", async () => {
    serve({ summary: () => summary({ period: "budget" }) });
    const windowed = await page();
    expect(windowed.options("Period")).toEqual([["", "This budget window"], ["today", "Today"], ["week", "This week"], ["month", "This month"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["all", "All time"]]);
    await windowed.unmount();
    serve({ summary: () => summary({ period: "today" }) });
    const daily = await page();
    expect(daily.options("Period")).toEqual([["", "Today"], ["week", "This week"], ["month", "This month"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["all", "All time"]]);
  });

  test("the period, the split and each filter ask again with their own arguments", async () => {
    const before = app.socket().sent.length;
    const seen: Record<string, string[]> = { provider: ["anthropic", "openai"], model: ["opus"], api_key: ["main", "unknown"], call_type: ["message", "wake", "brand_new"] };
    app.answer((request) => {
      if (request["name"] !== "usage") return undefined;
      const args = request["args"] as Record<string, unknown>;
      return args["last"] === "all" ? { mode: "summary_by", dimension: args["group_by"], period: "all", summary: (seen[String(args["group_by"])] ?? []).map((group) => ({ group, ...totals })) } : HOLD;
    });
    const { UsagePage } = await import("../../src/browser/settings/Usage.tsx");
    const snapshot = app.state().workspace.getSnapshot();
    const view = await mount(<UsagePage state={{ ...snapshot, characters: [{ ...snapshot.characters[0], name: "ada" }, { ...snapshot.characters[0], name: "bo" }] as typeof snapshot.characters }} />);
    await settle();
    expect(view.host.querySelectorAll(".settings-empty [role=status]").length, "both reports are on their way").toBe(2);
    expect(usageArgs(before), "the filters' choices wait until they are opened").toEqual([{}, { group_by: "model" }]);
    await type(view.host.querySelector("select[aria-label=Period]"), "30d");
    await type(view.host.querySelector("select[aria-label='Group by']"), "call_type");
    const filters = view.host.querySelector<HTMLDetailsElement>(".usage-filters");
    await acting(() => { if (filters !== null) { filters.open = true; filters.dispatchEvent(new Event("toggle")); } });
    await settle();
    const filter = (name: string) => [...view.host.querySelectorAll(".filter-grid label")].find((label) => label.querySelector("span")?.textContent === name)?.querySelector("select");
    const choices = (name: string) => [...filter(name)?.querySelectorAll("option") ?? []].map((option) => [option.getAttribute("value"), option.textContent]);
    expect([view.host.querySelector(".usage-filters summary")?.textContent, [...view.host.querySelectorAll(".filter-grid label span")].map((label) => label.textContent)]).toEqual(["Filters", ["Provider", "Model", "API key", "Type", "Character"]]);
    expect(["Provider", "Model", "API key", "Type", "Character"].map(choices)).toEqual([
      [["", "Any"], ["anthropic", "anthropic"], ["openai", "openai"]],
      [["", "Any"], ["opus", "opus"]],
      [["", "Any"], ["main", "main"], ["unknown", "Not recorded"]],
      [["", "Any"], ["message", "Reply"], ["wake", "Wake"], ["brand_new", "brand_new"]],
      [["", "Any"], ["ada", "ada"], ["bo", "bo"]],
    ]);
    await type(filter("Provider"), "anthropic");
    await type(filter("API key"), "main");
    await type(filter("Type"), "wake");
    await type(filter("Character"), "ada");
    await settle();
    const filtered = { last: "30d", provider: "anthropic", api_key: "main", call_type: "wake", character: "ada" };
    expect(usageArgs(before)).toEqual([
      {}, { group_by: "model" },
      { last: "30d" }, { last: "30d", group_by: "model" },
      { last: "30d", group_by: "call_type" },
      { last: "all", group_by: "provider" }, { last: "all", group_by: "model" }, { last: "all", group_by: "api_key" }, { last: "all", group_by: "call_type" },
      { last: "30d", provider: "anthropic" }, { last: "30d", provider: "anthropic", group_by: "call_type" },
      { last: "30d", provider: "anthropic", api_key: "main" }, { last: "30d", provider: "anthropic", api_key: "main", group_by: "call_type" },
      { last: "30d", provider: "anthropic", api_key: "main", call_type: "wake" }, { last: "30d", provider: "anthropic", api_key: "main", call_type: "wake", group_by: "call_type" },
      filtered, { ...filtered, group_by: "call_type" },
    ]);
    await type(filter("Provider"), "");
    await settle();
    expect(usageArgs(before).at(-2)).toEqual({ last: "30d", api_key: "main", call_type: "wake", character: "ada" });
  });

  test("a chosen filter the lists no longer hold stays chosen", async () => {
    app.answer((request) => {
      if (request["name"] !== "usage") return undefined;
      const args = request["args"] as Record<string, unknown>;
      return args["last"] === "all" ? { mode: "summary_by", dimension: args["group_by"], period: "all", summary: args["group_by"] === "model" && args["provider"] === undefined && filtered ? [] : [{ group: "opus", ...totals }] } : HOLD;
    });
    let filtered = false;
    const view = await page();
    const filters = view.host.querySelector<HTMLDetailsElement>(".usage-filters");
    await acting(() => { if (filters !== null) { filters.open = true; filters.dispatchEvent(new Event("toggle")); } });
    await settle();
    const model = [...view.host.querySelectorAll(".filter-grid label")].find((label) => label.querySelector("span")?.textContent === "Model")?.querySelector("select");
    await type(model, "opus");
    filtered = true;
    await acting(() => { if (filters !== null) { filters.open = false; filters.dispatchEvent(new Event("toggle")); } });
    await acting(() => { if (filters !== null) { filters.open = true; filters.dispatchEvent(new Event("toggle")); } });
    await settle();
    expect([model?.value, [...model?.querySelectorAll("option") ?? []].map((option) => option.getAttribute("value"))]).toEqual(["opus", ["", "opus"]]);
  });

  test("the split names what it was for, the kind of call and where the price came from in words, and a model or key as it is", async () => {
    serve({ grouped: (args) => ({ mode: "summary_by", dimension: args["group_by"], period: "day", summary: ({
      model: [{ group: "anthropic opus", ...totals }],
      call_type: [{ group: "tool_loop", ...totals }, { group: "mystery", ...totals }],
      kind: [{ group: "message_with_tools", ...totals }],
      cost_source: [{ group: "provider_reported", ...totals }],
      api_key: [{ group: "unknown", ...totals }, { group: "main", ...totals }],
    } as Record<string, unknown[]>)[String(args["group_by"])] ?? [] }) });
    const view = await page();
    const first = async (dimension: string) => {
      await type(view.host.querySelector("select[aria-label='Group by']"), dimension);
      await settle();
      return [...(view.section("Spending")?.querySelectorAll("tbody tr") ?? [])].map((row) => [row.querySelector("td")?.textContent, row.querySelector("td .mono") !== null]);
    };
    expect(await first("model")).toEqual([["anthropic opus", true]]);
    expect(await first("call_type")).toEqual([["Reply (tool loop)", false], ["mystery", false]]);
    expect(await first("kind")).toEqual([["Reply (with tools)", false]]);
    expect(await first("cost_source")).toEqual([["Provider-reported", false]]);
    expect(await first("api_key")).toEqual([["Not recorded", false], ["main", true]]);
  });

  test("worth a look says which calls cost more than they should have, which may be missing from the costs, which caches stay cold, and how much each rate limit allows", async () => {
    const format = await formats();
    serve({ summary: () => summary({
      anomaly_count_7d: 8, anomaly_counts_7d: [["unexpected_write", 1], ["keepalive_miss", 2], ["cold_keepalive", 1], ["keepalive_rewrote", 1], ["keepalive_double_miss", 2], ["odd", 1]].map(([anomaly, calls]) => ({ anomaly, calls, cache_write_tokens: 10 })),
      call_attempts: attempts(2, 1),
      cost_sources: [{ cost_source: "catalog", calls: 10, unpriced_calls: 0, total_cost: 1.5 }, { cost_source: "estimate", calls: 2, unpriced_calls: 1, total_cost: 0 }, { cost_source: "guess", calls: 4, unpriced_calls: 3, total_cost: 0 }],
      cache_health: [{ character: "ada", state: "warm", streak: 5 }, { character: "bo", state: "cold", streak: 2 }, { character: "cy", state: "cold", streak: 1 }],
      rate_limits: [{ host: "api.example", observed_at: DAY, requests_remaining: 40, requests_limit: 50, resets_at: DAY }, { host: "other", observed_at: DAY, requests_remaining: 5 }, { host: "quiet", observed_at: DAY }],
    }), anomalies: () => ({ mode: "anomalies", anomalies: [
      { ts: DAY, character: "ada", model: "opus", call_type: "message", anomaly: "unexpected_write", cache_read_tokens: 1000, cache_write_tokens: 2 },
      { ts: DAY, character: "bo", model: "haiku", call_type: "wake", anomaly: "strange", cache_read_tokens: 0, cache_write_tokens: 5 },
      { ts: DAY, character: "bo", model: "haiku", call_type: "keepalive", anomaly: null, cache_read_tokens: 0, cache_write_tokens: 0 },
    ] }) });
    const view = await page();
    expect(view.section("Anomalies & warnings")?.querySelector(".settings-description")?.textContent).toBe("Unexpected cache misses, unresolved calls, and unpriced usage.");
    expect(view.lines()).toEqual([
      "1 call in the last 7 days: rewrote the prompt cache instead of reading it.",
      "2 calls in the last 7 days: cache expired during keepalive.",
      "1 call in the last 7 days: keepalive ran on a cold cache.",
      "1 call in the last 7 days: keepalive rewrote most of the cache.",
      "2 calls in the last 7 days: keepalive missed the cache twice consecutively.",
      "1 call in the last 7 days: odd.",
      `3 calls unresolved (up to ${format.cost(0.25)} may be missing from totals).`,
      "1 unpriced call (counted as $0).",
      "3 calls unpriced (counted as $0).",
      "bo’s prompt cache has been cold for 2 consecutive calls.",
      `api.example: 40 / 50 requests remaining (resets ${format.time(DAY)}).`,
      "other: 5 / — requests remaining.",
      "quiet: unknown requests remaining.",
    ]);
    const since = app.socket().sent.length;
    const more = view.section("Anomalies & warnings")?.querySelector<HTMLDetailsElement>("details.usage-anomalies");
    expect([more?.querySelector("summary")?.textContent, usageArgs(since)]).toEqual(["Anomalous calls", []]);
    await acting(() => { if (more !== null && more !== undefined) { more.open = true; more.dispatchEvent(new Event("toggle")); } });
    await settle();
    expect(usageArgs(since)).toEqual([{ anomalies: true }]);
    expect(table(more ?? undefined)).toEqual({
      head: [["Time", ""], ["Character", ""], ["Model", ""], ["Type", ""], ["Anomaly", ""], ["Cache read", "number"], ["Cache write", "number"]],
      rows: [
        [[format.time(DAY), ""], ["ada", ""], ["opus", ""], ["Reply", ""], ["rewrote the prompt cache instead of reading it", ""], [(1000).toLocaleString(), "number"], ["2", "number"]],
        [[format.time(DAY), ""], ["bo", ""], ["haiku", ""], ["Wake", ""], ["strange", ""], ["0", "number"], ["5", "number"]],
        [[format.time(DAY), ""], ["bo", ""], ["haiku", ""], ["Cache keepalive", ""], ["—", ""], ["0", "number"], ["0", "number"]],
      ],
      empty: null,
    });
  });

  test("worth a look says when nothing is unusual, and hides the costly calls when there were none", async () => {
    serve({ summary: () => summary({ call_attempts: attempts(1, 0), cost_sources: [{ cost_source: "catalog", calls: 1, unpriced_calls: 0, total_cost: 1 }], cache_health: [{ character: "ada", state: "cold", streak: 1 }] }) });
    const view = await page();
    expect([view.lines(), view.section("Anomalies & warnings")?.querySelector("details") === null]).toEqual([[`1 unresolved call (up to ${(await formats()).cost(0.25)} may be missing from totals).`], true]);
    await view.unmount();
    serve();
    const calm = await page();
    expect(calm.lines()).toEqual(["No anomalies detected."]);
  });

  test("a report that can't be read says why where it would be", async () => {
    app.answer((request) => {
      if (request["name"] !== "usage") return undefined;
      throw new Error((request["args"] as Record<string, unknown>)["group_by"] === undefined ? "no ledger" : "no split");
    });
    const view = await page();
    expect([[...view.host.querySelectorAll("[role=alert]")].map((alert) => alert.textContent), view.titles()]).toEqual([["no ledger", "no split"], ["Spending", "Chat header"]]);
  });

  test("exports the report as CSV or TSV, and says when no export came back", async () => {
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    const made = spyOn(URL, "createObjectURL").mockReturnValue("blob:usage");
    const revoked = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const saved: [string, string][] = [];
    const clicks = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push([this.href, this.download]); });
    app.restores.push(() => { shown.mockRestore(); made.mockRestore(); revoked.mockRestore(); clicks.mockRestore(); });
    let exporting: (args: Record<string, unknown>) => unknown = () => HOLD;
    serve({ exported: (args) => exporting(args) });
    const view = await page();
    await type(view.host.querySelector("select[aria-label=Period]"), "week");
    await settle();
    const before = app.socket().sent.length;
    await click(button(view.host, "Export CSV"));
    expect([button(view.host, "Export CSV").disabled, button(view.host, "Export TSV").disabled]).toEqual([true, true]);
    const held = app.sent(before).find((request) => request["name"] === "usage");
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "usage", data: { mode: "csv", data: "a,b" } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await settle();
    expect([button(view.host, "Export CSV").disabled, button(view.host, "Export TSV").disabled]).toEqual([false, false]);
    exporting = (args) => args["export_tsv"] === true ? { mode: "tsv", data: "a\tb" } : summary();
    await click(button(view.host, "Export TSV"));
    await settle();
    await click(button(view.host, "Export CSV"));
    await settle();
    expect(usageArgs(before)).toEqual([{ last: "week", export_csv: true }, { last: "week", export_tsv: true }, { last: "week", export_csv: true }]);
    const blobs = await Promise.all(made.mock.calls.map(async ([blob]) => [(blob as Blob).type, await (blob as Blob).text()]));
    expect([blobs, saved]).toEqual([[["text/csv", "a,b"], ["text/tab-separated-values", "a\tb"]], [["blob:usage", "shore-usage.csv"], ["blob:usage", "shore-usage.tsv"]]]);
    expect(shown.mock.calls).toEqual([["The daemon didn’t return an export", "error"]]);
  });

  test("the chat's usage chip and the budget it follows are saved in this browser", async () => {
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const { display } = app.state();
    const kept = { ...display.getSnapshot().values };
    const shown = spyOn(toasts, "show");
    app.restores.push(() => { shown.mockRestore(); display.change("usage", kept.usage); display.change("budget", kept.budget); });
    serve({ summary: () => summary({ budgets: [budget("daily"), budget("odd:name")] }) });
    const view = await page();
    const usage = view.host.querySelector<HTMLSelectElement>("select[aria-label='Usage display']");
    const chosen = view.host.querySelector<HTMLSelectElement>("select[aria-label=Budget]");
    const measure = view.host.querySelector<HTMLSelectElement>("select[aria-label='Budget measure']");
    expect([...(view.section("Chat header")?.querySelectorAll(".setting-row .setting-text") ?? [])].map((row) => [row.querySelector(".setting-label")?.textContent, row.querySelector(".setting-description")?.textContent])).toEqual([
      ["Usage display", "Show a budget chip in the top bar."], ["Budget focus", "Which budget the chip tracks and whether it follows the cap or pace."],
    ]);
    expect(view.section("Chat header")?.querySelector(".settings-section-head .settings-description") === null).toBe(true);
    expect([view.options("Usage display"), view.options("Budget measure")]).toEqual([[["off", "Never"], ["warn", "Only near a limit"], ["always", "Always"]], [["auto", "Whichever is higher"], ["cap", "Spending cap"], ["pace", "Pace"]]]);
    expect([usage?.value, chosen?.value, measure?.value, view.options("Budget")]).toEqual(["off", "", "auto", [["", "Most used"], ["daily", "daily"], ["odd:name", "odd:name"]]]);
    await type(usage, "warn");
    const steps: [HTMLSelectElement | null, string][] = [[chosen, "daily"], [measure, "cap"], [chosen, ""], [measure, "pace"], [chosen, "daily"], [measure, "auto"], [chosen, ""]];
    const seen: string[] = [];
    for (const [select, value] of steps) {
      await type(select, value);
      seen.push(display.getSnapshot().values.budget);
    }
    expect([display.getSnapshot().values.usage, usage?.value, seen]).toEqual(["warn", "warn", ["daily", "daily:cap", "cap", "pace", "daily:pace", "daily", "auto"]]);
    expect([chosen?.value, measure?.value]).toEqual(["", "auto"]);
    await type(chosen, "odd:name");
    expect([display.getSnapshot().values.budget, shown.mock.calls]).toEqual(["auto", [["Error: Invalid display preference: budget", "error"]]]);
    await view.unmount();
    app.answer((request) => request["name"] === "usage" ? HOLD : undefined);
    const waiting = await page();
    expect(waiting.options("Budget")).toEqual([["", "Most used"]]);
  });
});
