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
const plans = (windows: unknown[], extra: Record<string, unknown> = {}) => ({ updated_at: DAY, subscription_type: "max", windows, ...extra });
const attempts = (pending: number, unresolved: number) => ({ pending, unresolved, estimated_cost_at_risk: 0.25 });
const summary = (extra: Record<string, unknown> = {}) => ({
  mode: "summary", period: "day", timezone: "UTC", summary: [], cache_health: [], anomaly_count_7d: 0, anomaly_counts_7d: [], cache_coverage: [], cost_sources: [], rate_limits: [],
  nanogpt_subscription: null, claude_plan_limits: null, agy_plan_limits: null, call_attempts: attempts(0, 0), budgets: [], ...extra,
});
const totals = { call_count: 1234, total_input: 1, total_output: 2, total_cache_read: 3, total_cache_write: 4, total_cost: 0.5 };

const login = (name: string, extra: Record<string, unknown> = {}) => ({
  name, kind: "login", enabled: true, standing: "works", detail: null, hint: name, env: null, checked_at: null, pinned: false, in_use: false, warn_on_fallback: false, limit: null, usage: null, windows: [], ...extra,
});
const provider = (name: string, credentials: unknown[], extra: Record<string, unknown> = {}) => ({
  name, enabled: true, sdk: name, base_url: null, discovery_enabled: false, keys: [], ignore_models: [], subscription: true, no_auth: false, selection: "manual", pinned: null, credentials,
  cache: { present: false, models: 0, visible: 0, hidden: 0, fetched_at: null }, ...extra,
});
const used = (window: string, percent: number, resets: string | null = DAY, label = window) => ({ window, label, percent_used: percent, resets_at: resets });

function serve(reports: { providers?: () => unknown[]; config?: (args: Record<string, unknown>) => unknown; select?: (args: Record<string, unknown>) => unknown; summary?: () => unknown; grouped?: (args: Record<string, unknown>) => unknown; anomalies?: () => unknown; exported?: (args: Record<string, unknown>) => unknown } = {}) {
  app.answer((request) => {
    if (request["name"] === "list_providers") return { providers: reports.providers?.() ?? [] };
    if (request["name"] === "config") return reports.config?.(request["args"] as Record<string, unknown>) ?? HOLD;
    if (request["name"] === "select_credential") return reports.select?.(request["args"] as Record<string, unknown>) ?? HOLD;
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
const bars = (root: ParentNode | null | undefined) => [...(root?.querySelectorAll(".limit") ?? [])].map((item) => {
  const track = item.querySelector("[role=progressbar]");
  return {
    says: [".limit-name", ".limit-used", ".limit-resets", ".limit-past"].map((part) => item.querySelector(part)?.textContent ?? null),
    track: [track?.className, track?.getAttribute("aria-label"), track?.getAttribute("aria-valuenow"), track?.querySelector("span")?.style.width],
  };
});
const logins = (root: ParentNode | null | undefined) => [...(root?.querySelectorAll("li.login") ?? [])].map((item) => [item.querySelector(".setting-label")?.textContent, [...item.querySelectorAll(".login-head .login-plan, .tag")].map((part) => part.textContent), [...item.querySelectorAll("button")].map((each) => each.getAttribute("aria-label"))]);
const usageArgs = (since: number) => app.sent(since).filter((request) => request["name"] === "usage").map((request) => request["args"]);

describe("the usage page", () => {
  test("the limits come first: each login with its plan and how much of each of its limits is used, whether it is in use or not, then each budget, whatever the period", async () => {
    const format = await formats();
    const { resetWords } = await import("../../src/browser/settings/logins.tsx");
    serve({
      providers: () => [
        provider("claude_agent", [login("work", { plan: "Max", in_use: true, windows: [used("five_hour", 1.2), used("seven_day", 0.004, null)] }), login("home", { windows: [used("five_hour", 0.25), used("fable", 0.5, DAY, "Fable weekly")] }), login("old", { standing: "signed_out" })]),
        provider("anthropic", [login("main", { kind: "api_key" }), login("second", { kind: "api_key" })], { selection: "order" }),
        provider("off", [login("a"), login("b")], { enabled: false }),
      ],
      summary: () => summary({
        budgets: [budget("daily", { percent_used: 1.006, current_cost: 2.012, over_limit: true, effective_action: "block", status: "over_limit", pace: pace(0.5) }), budget("tiny", { percent_used: 0.004 })],
        claude_plan_limits: plans([limit("five_hour", { percent_used: 1.2, over_limit: true, action: "pause_background", status: "over_limit" }), limit("seven_day", { percent_used: 0.004, resets_at: null })], { account: "work" }),
      }),
    });
    const view = await page();
    expect(view.titles()).toEqual(["Limits", "Spending", "Chat header"]);
    const limits = view.section("Limits");
    expect([[...(limits?.querySelectorAll(".login-provider") ?? [])].map((each) => each.textContent), logins(limits)], "only providers whose login is picked by hand").toEqual([["Claude"], [["work", ["Max", "In use"], []], ["home", [], ["Use home"]], ["old", ["Signed out"], []]]]);
    const resets = resetWords(DAY, Date.now());
    expect(bars(limits)).toEqual([
      { says: ["5-hour limit", "120%", resets, "Background work paused"], track: ["budget-track over_limit", "work: 5-hour limit", "100", "100%"] },
      { says: ["Weekly limit", "0%", "no reset reported", null], track: ["budget-track ok", "work: Weekly limit", "0", "0%"] },
      { says: ["5-hour limit", "25%", resets, null], track: ["budget-track ok", "home: 5-hour limit", "25", "25%"] },
      { says: ["Fable weekly", "50%", resets, null], track: ["budget-track ok", "home: Fable weekly", "50", "50%"] },
      { says: ["daily", "101%", resets, `${format.cost(2.012)} of ${format.cost(2)} · day · over limit (block) · pace 50%`], track: ["budget-track over_limit", "daily budget", "100", "100%"] },
      { says: ["tiny", "0%", resets, `${format.cost(0.5)} of ${format.cost(2)} · day`], track: ["budget-track ok", "tiny budget", "0", "0%"] },
    ]);
    await click(button(view.host, "Manage logins"));
    expect(location.hash).toBe("#settings/providers");
  });

  test("another login is one click away: it is asked for, the page says when it takes over and can keep the old one until then, and its limits show once it is in use", async () => {
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    app.restores.push(() => { shown.mockRestore(); });
    let stage: "work" | "waiting" | "home" = "work";
    const list = () => [provider("claude_agent", [login("work", { in_use: stage !== "home", windows: [used("five_hour", 1)] }), login("home", { in_use: stage === "home", ...(stage === "waiting" ? { next: true } : {}), windows: [used("five_hour", 0.1)] })])];
    serve({ providers: list, select: (args) => { stage = args["credential"] === "home" ? "waiting" : "work"; return { provider: list()[0], message: `now ${String(args["credential"])}`, file: "/srv/shore/config.toml" }; }, summary: () => summary() });
    const view = await page();
    const since = app.socket().sent.length;
    const note = () => view.section("Limits")?.querySelector(".login-group > .setting-description")?.textContent ?? null;
    expect([logins(view.section("Limits")), note()]).toEqual([[["work", ["In use"], []], ["home", [], ["Use home"]]], null]);
    await click(button(view.host, "Use home"));
    await settle();
    expect([logins(view.section("Limits")), note()]).toEqual([[["work", ["In use"], ["Keep using work"]], ["home", ["Next"], []]], "Switches to home when replies in progress have finished"]);
    expect([usageArgs(since).length > 0, shown.mock.calls], "the limits are read again").toEqual([true, [["now home"]]]);
    await click(button(view.host, "Keep using work"));
    await settle();
    expect([logins(view.section("Limits")), note()]).toEqual([[["work", ["In use"], []], ["home", [], ["Use home"]]], null]);
    expect(app.sent(since).filter((request) => request["name"] === "select_credential").map((request) => request["args"])).toEqual([{ provider: "claude_agent", credential: "home" }, { provider: "claude_agent", credential: "work" }]);
    await click(button(view.host, "Use home"));
    await settle();
    stage = "home";
    const deadline = performance.now() + 4000;
    while (logins(view.section("Limits"))[1]?.[1]?.[0] !== "In use" && performance.now() < deadline) await acting(() => Bun.sleep(50));
    expect(logins(view.section("Limits")), "it looks again by itself until the switch is made").toEqual([["work", [], ["Use work"]], ["home", ["In use"], []]]);
  });

  test("limits no login reports are listed on their own, agy's named by the models they cover, and one past its limit says what it stops", async () => {
    serve({ providers: () => [provider("agy", [login("google", { kind: "none", in_use: true })])], summary: () => summary({
      claude_plan_limits: plans([limit("five_hour", { percent_used: 1, over_limit: true, action: "block", status: "over_limit" })]),
      agy_plan_limits: { updated_at: DAY, groups: [
        { name: "Gemini Models", windows: [limit("five_hour", { percent_used: 0.25 }), limit("seven_day", { percent_used: 1, over_limit: true, action: "block", status: "over_limit" })] },
        { name: "Claude and GPT models", windows: [limit("seven_day", { percent_used: 0, resets_at: null })] },
      ] },
    }) });
    const view = await page();
    expect(bars(view.section("Limits")).map(({ says: [name, percent, , past] }) => [name, percent, past])).toEqual([
      ["Claude 5-hour limit", "100%", "Claude calls blocked"],
      ["Agy Gemini Models 5-hour limit", "25%", null],
      ["Agy Gemini Models weekly limit", "100%", "Agy calls blocked"],
      ["Agy Claude and GPT models weekly limit", "0%", null],
    ]);
  });

  test("an agy login in use says under each of its limits what stops past it, and another login of agy's doesn't", async () => {
    const [gemini, others] = ["Gemini Models", "Claude and GPT models"];
    const windows = (share: number) => [used(`agy ${gemini} 5-hour limit`, share, DAY, `${gemini} five hour limit`), used(`agy ${gemini} weekly limit`, share, DAY, `${gemini} weekly limit`), used(`agy ${others} weekly limit`, share, DAY, `${others} weekly limit`), used("Gemini Models daily limit", share, DAY, "Gemini Models daily limit")];
    const past = { percent_used: 0.85, over_limit: true, status: "over_limit" };
    serve({ providers: () => [provider("agy", [login("ada", { in_use: true, windows: windows(0.85) }), login("bo", { windows: windows(0.85) })])], summary: () => summary({ agy_plan_limits: { updated_at: DAY, account: "ada", groups: [
      { name: gemini, windows: [limit("five_hour", { percent_used: 0.85, crossed_warn_at: [0.8], status: "warning" }), limit("seven_day", { ...past, action: "pause_wakes" })] },
      { name: others, windows: [limit("seven_day", { ...past, action: "block" })] },
    ] } }) });
    const view = await page();
    expect(bars(view.section("Limits")).map(({ says, track }) => [says[0], says[3], track[0]])).toEqual([
      ["Gemini Models five hour limit", null, "budget-track warning"], ["Gemini Models weekly limit", "Wakes paused", "budget-track ok"], ["Claude and GPT models weekly limit", "Agy calls blocked", "budget-track over_limit"], ["Gemini Models daily limit", null, "budget-track ok"],
      ["Gemini Models five hour limit", null, "budget-track ok"], ["Gemini Models weekly limit", null, "budget-track ok"], ["Claude and GPT models weekly limit", null, "budget-track ok"], ["Gemini Models daily limit", null, "budget-track ok"],
    ]);
  });

  test("a reset within a day is a time, and one a day off or more has its day", async () => {
    const { resetWords } = await import("../../src/browser/settings/logins.tsx");
    const now = Date.parse(DAY);
    const at = (ms: number) => new Date(now + ms);
    const [clock, dayAndClock] = [new Intl.DateTimeFormat(undefined, { timeStyle: "short" }), new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })];
    const day = 86_400_000;
    expect([day / 8, day - 1, day, day * 2].map((ms) => resetWords(at(ms).toISOString(), now))).toEqual([
      `resets ${clock.format(at(day / 8))}`, `resets ${clock.format(at(day - 1))}`, `resets ${dayAndClock.format(at(day))}`, `resets ${dayAndClock.format(at(day * 2))}`,
    ]);
    expect(resetWords(null, now)).toBe("no reset reported");
  });

  test("a limit's bar runs from nothing to all of it, and its reset has the full date when there is one", async () => {
    const { LimitLine } = await import("../../src/browser/settings/logins.tsx");
    const format = await formats();
    const view = await mount(<><LimitLine name="a" used={0.5} resets={DAY} status="ok" /><LimitLine name="b" used={0.5} resets={null} status="ok" /></>);
    expect([...view.host.querySelectorAll("[role=progressbar]")].map((bar) => [bar.getAttribute("aria-label"), bar.getAttribute("aria-valuemin"), bar.getAttribute("aria-valuemax")])).toEqual([["a", "0", "100"], ["b", "0", "100"]]);
    expect([...view.host.querySelectorAll(".limit-resets")].map((resets) => resets.getAttribute("title"))).toEqual([format.time(DAY), null]);
  });

  test("what is said of a provider's choice of key or login", async () => {
    const { selectionLine } = await import("../../src/browser/settings/logins.tsx");
    const line = (credentials: unknown[], extra: Record<string, unknown>) => selectionLine(provider("x", credentials, extra) as never);
    expect([line([], { selection: "order", pinned: "spare" }), line([], { selection: "order" }), line([login("a")], {}), line([login("a"), login("b", { next: true })], {})]).toEqual([
      "Pinned to spare", "Automatic (first working key in order)", "Manual (stays on the chosen login)", "Switches to b when replies in progress have finished",
    ]);
  });

  function wakes(policies: Record<string, Record<string, unknown>>, answered: (args: Record<string, unknown>) => unknown = () => undefined) {
    const standing = (window: string, share: number) => {
      const policy = { limit_action: "pause_background", limit_fraction: 1, ...policies[window] };
      const past = share >= policy.limit_fraction;
      return limit(window, { percent_used: share, limit_at: policy.limit_fraction, action: policy.limit_action, over_limit: past, status: past ? "over_limit" : "ok" });
    };
    const since = app.socket().sent.length;
    serve({
      providers: () => [provider("claude_agent", [login("work", { in_use: true, windows: [used("five_hour", 0.1), used("seven_day", 0.55)] })])],
      summary: () => summary({ claude_plan_limits: plans([standing("five_hour", 0.1), standing("seven_day", 0.55)]) }),
      config: (args) => {
        const other = answered(args);
        if (other !== undefined) return other;
        const [, window = "", setting = ""] = String(args["key"]).split(".");
        policies[window] = { ...policies[window], [setting]: setting === "limit_fraction" ? Number(args["value"]) : args["value"] };
        return { set: args["key"], value: args["value"], previous: null, file: "/srv/shore/config.toml", action: "added", restart_required: [], masked_by_preference: null };
      },
    });
    return { saved: () => app.sent(since).filter((request) => request["name"] === "config").map((request) => { const { key, value } = request["args"] as Record<string, unknown>; return [key, value]; }) };
  }
  const pauses = (root: ParentNode) => [...root.querySelectorAll<HTMLSelectElement>(".wake-pause select")];
  const offered = (select: HTMLSelectElement | undefined) => [...select?.options ?? []].map((option) => option.textContent);
  const pausedAt = (root: ParentNode) => pauses(root).map((select) => [select.getAttribute("aria-label"), [...select.options].find((option) => option.selected)?.textContent, select.disabled]);
  const weekly = (view: { host: ParentNode }) => pauses(view.host)[1];
  const heldBack = (view: { host: ParentNode }) => bars(view.host).map(({ says, track }) => [says[0], track[0], says[3]]);

  test("wakes can be paused before a plan's limit is used up: the share is saved for that limit alone, and the page says so at once, without calling half a week nearly used up", async () => {
    const { saved } = wakes({});
    const view = await page();
    const shares = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10];
    expect([view.host.querySelector(".wake-pause .setting-label")?.textContent, pausedAt(view.host)]).toEqual(["Pause wakes at", [["Pause wakes: 5-hour limit", "100% of the 5-hour limit", false], ["Pause wakes: weekly limit", "100% of the weekly limit", false]]]);
    expect(offered(weekly(view))).toEqual(shares.map((share) => `${String(share)}% of the weekly limit`));
    await type(weekly(view), "0.5");
    await settle();
    expect(saved()).toEqual([["plan_limits.seven_day.limit_action", "pause_wakes"], ["plan_limits.seven_day.limit_fraction", "0.5"]]);
    expect([pausedAt(view.host).map(([, share]) => share), heldBack(view)]).toEqual([["100% of the 5-hour limit", "50% of the weekly limit"], [["5-hour limit", "budget-track ok", null], ["Weekly limit", "budget-track ok", "Wakes paused"]]]);
    await type(weekly(view), "1");
    await settle();
    expect(saved().slice(2), "a limit used up holds back all background work, as it does when nothing is set").toEqual([["plan_limits.seven_day.limit_action", "pause_background"], ["plan_limits.seven_day.limit_fraction", "1"]]);
    expect([pausedAt(view.host)[1]?.[1], heldBack(view)[1]]).toEqual(["100% of the weekly limit", ["Weekly limit", "budget-track ok", null]]);
  });

  test("the share just chosen shows while it is being saved, also when an earlier one is saved first, and goes back with the reason when it can't be saved", async () => {
    const { toasts } = await import("../../src/browser/ui/toast.tsx");
    const shown = spyOn(toasts, "show");
    app.restores.push(() => { shown.mockRestore(); });
    wakes({}, ({ value }) => value === "0.7" ? HOLD : undefined);
    const view = await page();
    await type(weekly(view), "0.9");
    await type(weekly(view), "0.7");
    await settle();
    expect([weekly(view)?.value, shown.mock.calls]).toEqual(["0.7", []]);
    await view.unmount();

    const failing = wakes({ seven_day: { limit_action: "pause_wakes", limit_fraction: 0.8 } }, () => { throw new Error("config.toml can't be written"); });
    const again = await page();
    await type(weekly(again), "0.6");
    await settle();
    expect([weekly(again)?.value, failing.saved().length, shown.mock.calls.map(([text]) => text)]).toEqual(["0.8", 1, ["config.toml can't be written"]]);
  });

  test("what the config says of a limit is shown as it is: a share of its own among the others, never when the limit only warns, and no change from here to one that blocks every call", async () => {
    wakes({ five_hour: { limit_action: "block", limit_fraction: 0.5 }, seven_day: { limit_action: "pause_background", limit_fraction: 0.85 } });
    const view = await page();
    expect(pausedAt(view.host)).toEqual([["Pause wakes: 5-hour limit", "50% of the 5-hour limit", true], ["Pause wakes: weekly limit", "85% of the weekly limit", false]]);
    expect(offered(weekly(view)).slice(0, 4)).toEqual(["100% of the weekly limit", "90% of the weekly limit", "85% of the weekly limit", "80% of the weekly limit"]);
    await view.unmount();

    const { saved } = wakes({ seven_day: { limit_action: "warn", limit_fraction: 0.5 } });
    const warned = await page();
    expect([offered(weekly(warned)).slice(0, 2), pausedAt(warned.host)[1], heldBack(warned)[1]]).toEqual([["Never", "100% of the weekly limit"], ["Pause wakes: weekly limit", "Never", false], ["Weekly limit", "budget-track over_limit", null]]);
    await type(weekly(warned), "0.8");
    await settle();
    expect([saved().length, offered(weekly(warned))[0], pausedAt(warned.host)[1]?.[1]]).toEqual([2, "100% of the weekly limit", "80% of the weekly limit"]);
  });

  test("wakes are paused by the limits a plan has, agy's too, and without a plan there is nothing to set", async () => {
    serve({ summary: () => summary({ agy_plan_limits: { updated_at: DAY, groups: [{ name: "Gemini Models", windows: [limit("seven_day", { action: "pause_wakes", limit_at: 0.8 })] }, { name: "Claude and GPT models", windows: [limit("seven_day", { action: "pause_wakes", limit_at: 0.8 })] }] } }) });
    const view = await page();
    expect(pausedAt(view.host)).toEqual([["Pause wakes: weekly limit", "80% of the weekly limit", false]]);
    await view.unmount();
    serve({ summary: () => summary({ budgets: [budget("daily")] }) });
    expect((await page()).host.querySelector(".wake-pause") === null).toBe(true);
  });

  const windowed = [used("five_hour", 0.5)];
  async function limitsOf(providers: unknown[], { claude = null, agy = null }: { claude?: unknown; agy?: unknown } = {}) {
    const { LoginLimits } = await import("../../src/browser/settings/logins.tsx");
    const view = await mount(<LoginLimits providers={providers as never} claude={claude as never} agy={agy as never} changed={() => {}} none="nothing" />);
    const shown = {
      groups: [...view.host.querySelectorAll(".login-group")].map((group) => [group.querySelector("h3")?.textContent, group.querySelector("ul")?.getAttribute("aria-label")]),
      loose: [...view.host.querySelectorAll(":scope > .rows.login .limit-name")].map((name) => name.textContent),
      tracks: [...view.host.querySelectorAll("li.login .budget-track")].map((track) => track.className),
      text: view.host.textContent,
    };
    await view.unmount();
    return shown;
  }

  test("a provider's logins are listed when there is a choice of them or one has limits to show", async () => {
    const heads = async (credentials: unknown[]) => (await limitsOf([provider("claude_agent", credentials)])).groups.length;
    expect([await heads([login("a")]), await heads([login("a", { windows: windowed })]), await heads([login("a"), login("b")])]).toEqual([0, 1, 1]);
    expect((await limitsOf([provider("claude_agent", [login("a")])])).text).toBe("nothing");
  });

  test("providers of the same kind go by their own names, and one of a kind by its plan's", async () => {
    const claude = (name: string) => provider(name, [login("a"), login("b")], { sdk: "claude_agent" });
    const agy = provider("google", [login("c"), login("d")], { sdk: "agy" });
    expect((await limitsOf([claude("home"), claude("work"), agy])).groups).toEqual([["home", "home logins"], ["work", "work logins"], ["agy", "agy logins"]]);
    expect((await limitsOf([claude("home"), agy])).groups).toEqual([["Claude", "Claude logins"], ["agy", "agy logins"]]);
  });

  test("a plan's limits stand on their own unless the login in use for it shows them", async () => {
    const claude = plans([limit("seven_day")]);
    const agy = { updated_at: DAY, groups: [{ name: "Gemini Models", windows: [limit("seven_day")] }] };
    const using = provider("claude_agent", [login("a", { in_use: true, windows: windowed }), login("b")]);
    expect((await limitsOf([using], { claude, agy })).loose).toEqual(["Agy Gemini Models weekly limit"]);
    const unread = provider("claude_agent", [login("a", { in_use: true }), login("b", { windows: windowed })]);
    expect((await limitsOf([unread], { claude })), "one login's limits and one of its plan's").toMatchObject({ groups: [["Claude", "Claude logins"]], loose: ["Claude weekly limit"] });
  });

  test("a login used up is marked so, and one waiting its turn can be kept from it", async () => {
    const claude = plans([limit("five_hour")]);
    const shown = await limitsOf([provider("claude_agent", [login("a", { in_use: true, windows: [used("five_hour", 0.99)] }), login("b", { next: true, windows: [used("five_hour", 1), used("seven_day", 0.999)] })])], { claude });
    expect(shown.tracks).toEqual(["budget-track ok", "budget-track over_limit", "budget-track ok"]);
    expect(shown.text).toContain("In useKeep");
    expect((await limitsOf([provider("claude_agent", [login("a", { in_use: true }), login("b")])])).text).toContain("bValidUse");
  });

  test("with no limits set the page says how to set one, a plan limit or a budget alone shows on its own, and logins that can't be listed say why with the limits still there", async () => {
    const answers = [summary(), summary({ claude_plan_limits: plans([limit("seven_day")]) }), summary({ agy_plan_limits: { updated_at: DAY, groups: [{ name: "Gemini Models", windows: [limit("seven_day")] }] } }), summary({ budgets: [budget("daily")] })];
    for (const [heads, empty] of [[[], "No spending limits configured. Add a [[budgets]] section in configuration to cap spending."], [["Claude weekly limit"], null], [["Agy Gemini Models weekly limit"], null], [["daily"], null]] as const) {
      const next = answers.shift();
      serve({ summary: () => next });
      const view = await page();
      expect([bars(view.section("Limits")).map(({ says }) => says[0]), view.section("Limits")?.querySelector(".settings-empty")?.textContent ?? null]).toEqual([[...heads], empty]);
      await view.unmount();
    }
    serve({ providers: () => { throw new Error("no logins"); }, summary: () => summary({ budgets: [budget("daily")] }) });
    const view = await page();
    expect([view.section("Limits")?.querySelector("[role=alert]")?.textContent, bars(view.section("Limits")).map(({ says }) => says[0])]).toEqual(["no logins", ["daily"]]);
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
      ["model", "By model"], ["provider", "By provider"], ["call_type", "By call type"], ["kind", "By call kind"], ["api_key", "By API key"], ["cost_source", "By pricing source"], ["reminder", "By reminder"],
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
    const inBudget = await page();
    expect(inBudget.options("Period")).toEqual([["", "This budget window"], ["today", "Today"], ["week", "This week"], ["month", "This month"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["all", "All time"]]);
    await inBudget.unmount();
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

  test("the split names what it was for, the kind of call and where the price came from in words, a model or key as it is, and a reminder with the first line of its note", async () => {
    serve({ grouped: (args) => ({ mode: "summary_by", dimension: args["group_by"], period: "day", summary: ({
      model: [{ group: "anthropic opus", ...totals }],
      call_type: [{ group: "tool_loop", ...totals }, { group: "mystery", ...totals }],
      kind: [{ group: "message_with_tools", ...totals }],
      cost_source: [{ group: "provider_reported", ...totals }],
      api_key: [{ group: "unknown", ...totals }, { group: "main", ...totals }],
      reminder: [{ group: "ada #3", note: "Water the beans,\nall of them", ...totals }, { group: "ada #4", note: "n".repeat(61), ...totals }, { group: "ada #5", ...totals }, { group: "unknown", ...totals }, { group: "none", ...totals }],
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
    expect(await first("reminder")).toEqual([["ada #3 Water the beans,", true], [`ada #4 ${"n".repeat(59)}…`, true], ["ada #5", true], ["Not recorded", false], ["No reminder", false]]);
  });

  test("worth a look says which calls cost more than they should have, which may be missing from the costs, which caches stay cold, and how much each rate limit allows", async () => {
    const format = await formats();
    serve({ summary: () => summary({
      anomaly_count_7d: 8, anomaly_counts_7d: [["unexpected_write", 1], ["keepalive_miss", 2], ["cold_keepalive", 1], ["keepalive_rewrote", 1], ["keepalive_double_miss", 2], ["odd", 1]].map(([anomaly, calls]) => ({ anomaly, calls, cache_write_tokens: 10 })),
      call_attempts: attempts(2, 1),
      cost_sources: [{ cost_source: "catalog", calls: 10, unpriced_calls: 0, total_cost: 1.5 }, { cost_source: "estimate", calls: 2, unpriced_calls: 1, total_cost: 0 }, { cost_source: "guess", calls: 4, unpriced_calls: 3, total_cost: 0 }],
      cache_health: [{ character: "ada", state: "warm", streak: 5 }, { character: "bo", state: "cold", streak: 2 }, { character: "cy", state: "cold", streak: 1 }],
      rate_limits: [{ host: "api.example", observed_at: DAY, requests_remaining: 40, requests_limit: 50, resets_at: DAY }, { host: "other", observed_at: DAY, requests_remaining: 5 }, { host: "quiet", observed_at: DAY }],
    }), anomalies: () => ({ mode: "anomalies", period: "7d", anomalies: [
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

  test("as many rate limits as warnings, or as calls out of the ordinary, are still shown", async () => {
    const rate = { host: "api.example", observed_at: DAY, requests_limit: 10, requests_remaining: 5 };
    for (const [extra, lines] of [[{ rate_limits: [rate], call_attempts: attempts(1, 0) }, 2], [{ rate_limits: [rate], anomaly_count_7d: 1 }, 1]] as const) {
      serve({ summary: () => summary(extra) });
      const view = await page();
      expect(view.lines()).toHaveLength(lines);
      await view.unmount();
    }
  });

  test("the limits say they are loading until the logins are in, and the page's tables name each cell's column for narrow screens", async () => {
    app.answer((request) => request["name"] === "list_providers" ? HOLD : request["name"] !== "usage" ? undefined
      : (request["args"] as Record<string, unknown>)["group_by"] === undefined ? summary({ summary: [{ provider: "anthropic", model: "opus", ...totals }] }) : { mode: "summary_by", dimension: "model", period: "day", summary: [{ group: "opus", ...totals }] });
    const view = await page();
    expect(view.section("Limits")?.querySelectorAll(".spinner").length).toBe(1);
    const cells = [...view.host.querySelectorAll(".data-table tbody tr")][0]?.querySelectorAll("td") ?? [];
    const heads = [...view.host.querySelectorAll(".data-table thead th")].map((head) => head.textContent);
    expect([[...cells].map((cell) => cell.getAttribute("data-label")), heads.length > 6]).toEqual([heads, true]);
    expect(view.host.querySelector(".usage-filters summary svg")?.getAttribute("width")).toBe("14");
  });

  test("with nothing unusual there are no warnings, and the costly calls are left out when there were none", async () => {
    serve({ summary: () => summary({ call_attempts: attempts(1, 0), cost_sources: [{ cost_source: "catalog", calls: 1, unpriced_calls: 0, total_cost: 1 }], cache_health: [{ character: "ada", state: "cold", streak: 1 }] }) });
    const view = await page();
    expect([view.lines(), view.section("Anomalies & warnings")?.querySelector("details") === null]).toEqual([[`1 unresolved call (up to ${(await formats()).cost(0.25)} may be missing from totals).`], true]);
    await view.unmount();
    serve();
    const calm = await page();
    expect(calm.titles()).toEqual(["Limits", "Spending", "Chat header"]);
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
    const choice = async (name: string) => {
      if (view.host.querySelector("[role=menu][aria-label=Export]") === null) await click(button(view.host, "Export"));
      const item = [...view.host.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label=Export] [role=menuitem]")].find((each) => each.textContent === name);
      if (item === undefined) throw new Error(`no ${name} in the menu`);
      return item;
    };
    await click(await choice("Export CSV"));
    expect([(await choice("Export CSV")).disabled, (await choice("Export TSV")).disabled]).toEqual([true, true]);
    const held = app.sent(before).find((request) => request["name"] === "usage");
    app.socket().receive({ type: "command_output", rid: held?.["rid"], name: "usage", data: { mode: "csv", data: "a,b" } });
    app.socket().receive({ type: "request_finished", rid: held?.["rid"], outcome: "completed" });
    await settle();
    expect([(await choice("Export CSV")).disabled, (await choice("Export TSV")).disabled]).toEqual([false, false]);
    exporting = (args) => args["export_tsv"] === true ? { mode: "tsv", data: "a\tb" } : summary();
    await click(await choice("Export TSV"));
    await settle();
    await click(await choice("Export CSV"));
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
