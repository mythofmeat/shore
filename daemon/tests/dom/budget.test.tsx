import { afterEach, expect, test } from "bun:test";

import type { ChromeSnapshot } from "../../src/browser/workspace.ts";
import { HOLD, useApp } from "./app.ts";
import { acting, click, mount } from "./dom.ts";

const app = useApp();
const settle = async () => { await acting(() => Bun.sleep(5)); };

const DAY = "2026-11-10T00:00:00Z";
const level = { status: "ok", action: "warn", effective_action: "warn", warning_thresholds: [], crossed_warn_at: [], over_limit: false };
const pace = (percent: number) => ({ ...level, period: "day", window_start: DAY, window_end: DAY, allowance: 1, base_allowance: 1, rollover: 0, debt_adjustment: 0, current_cost: 0.5, remaining: 0.5, percent_used: percent, periods_remaining: 3 });
const budget = (name: string, extra: Record<string, unknown> = {}) => ({
  ...level, name, period: "day", period_start: DAY, period_end: DAY, reset_at: DAY, timezone: "UTC", current_cost: 0.5, cost_limit: 2, percent_used: 0.25,
  compaction_allowed_over_budget: true, filters: { character: null, provider: null, api_key: null, model: null, call_type: null, usage_kind: [] }, ...extra,
});
const limit = (window: string, extra: Record<string, unknown> = {}) => ({ ...level, window, percent_used: 0.42, resets_at: DAY, limit_at: 0.9, ...extra });
const plans = (windows: unknown[], extra: Record<string, unknown> = {}) => ({ updated_at: DAY, subscription_type: "max", windows, ...extra });
const report = (budgets: unknown[], claude_plan_limits?: unknown, agy_plan_limits?: unknown) => ({
  mode: "budget", timezone: "UTC", budgets, call_attempts: { pending: 0, unresolved: 0, estimated_cost_at_risk: 0 },
  ...(claude_plan_limits === undefined ? {} : { claude_plan_limits }), ...(agy_plan_limits === undefined ? {} : { agy_plan_limits }),
});

afterEach(async () => {
  const { display } = app.state();
  await acting(() => { display.change("usage", "off"); display.change("budget", "auto"); });
});

async function shown(usage: string, focus = "auto") {
  const { display } = app.state();
  await acting(() => { display.change("usage", usage); display.change("budget", focus); });
}

async function chrome(over: Partial<ChromeSnapshot> = {}): Promise<ChromeSnapshot> {
  const { chromeOf } = await import("../../src/browser/chrome.ts");
  return { ...chromeOf(undefined, app.state().workspace.getSnapshot()), status: "ready", character: "ada", thread: "story", spendingRequestsFinished: 0, ...over };
}

async function chip(state: ChromeSnapshot) {
  const { BudgetChip } = await import("../../src/browser/chat/budget.tsx");
  const view = await mount(<BudgetChip state={state} />);
  await settle();
  const found = () => view.host.querySelector<HTMLButtonElement>(".budget-chip");
  return {
    ...view,
    found,
    rerender: async (next: ChromeSnapshot) => { await view.update(<BudgetChip state={next} />); await settle(); },
    budget: () => {
      const button = found();
      return button === null ? null : [button.className, button.title, button.textContent, button.querySelector<HTMLElement>(".budget-chip-bar span")?.style.width];
    },
    plan: () => {
      const button = found();
      return button === null ? null : [button.title, ...[...button.querySelectorAll<HTMLElement>(".budget-chip-window")].map((window) => [window.className, window.textContent, window.querySelector<HTMLElement>(".budget-chip-bar span")?.style.width])];
    },
  };
}

const asked = (since: number) => app.sent(since).filter((request) => request["name"] === "usage").map((request) => request["args"]);

test("the usage chip asks for the budgets only while usage is shown and the daemon is ready, and goes when usage is turned off", async () => {
  app.answer((request) => request["name"] === "usage" ? report([budget("Daily")]) : undefined);
  const since = app.socket().sent.length;
  const off = await chip(await chrome());
  expect([off.budget(), asked(since)]).toEqual([null, []]);
  await off.unmount();
  await shown("always");
  const away = await chip(await chrome({ status: "reconnecting" }));
  expect([away.budget(), asked(since)]).toEqual([null, []]);
  await away.rerender(await chrome());
  expect([away.budget(), asked(since)]).toEqual([["budget-chip ", "Daily: 25% of cap used", "Daily 25% · $0.50", "25%"], [{ budget: true }]]);
  await shown("off");
  expect(away.budget()).toBeNull();
});

test("the chip shows the budget in focus: the fullest by default or the one named, its pace when asked, a warning once one is crossed, and the cost to the cent", async () => {
  let budgets: unknown[] = [];
  app.answer((request) => request["name"] === "usage" ? report(budgets) : undefined);
  const looks = async (next: unknown[], usage = "always", focus = "auto") => {
    budgets = next;
    await shown(usage, focus);
    const view = await chip(await chrome());
    const seen = view.budget();
    await view.unmount();
    return seen;
  };
  const DAILY = budget("Daily", { percent_used: 0.42, current_cost: 0.845 });
  const WEEKLY = budget("Weekly", { percent_used: 0.1, current_cost: 3 });
  expect(await looks([WEEKLY, DAILY])).toEqual(["budget-chip ", "Daily: 42% of cap used", "Daily 42% · $0.84", "42%"]);
  expect(await looks([DAILY, WEEKLY], "always", "weekly")).toEqual(["budget-chip ", "Weekly: 10% of cap used", "Weekly 10% · $3.00", "10%"]);
  expect(await looks([budget("Daily", { pace: pace(0.6) })], "always", "Daily:pace")).toEqual(["budget-chip ", "Daily: 60% of pace used", "Daily 60% · $0.50", "60%"]);
  expect((await looks([budget("Daily", { crossed_warn_at: [0.8], percent_used: 0.8 })]))?.[0]).toBe("budget-chip warning");
  expect(await looks([budget("Daily", { over_limit: true, percent_used: 1.3 })])).toEqual(["budget-chip warning", "Daily: 130% of cap used", "Daily 130% · $0.50", "100%"]);
  expect(await looks([DAILY], "warn"), "nothing to warn about").toBeNull();
  expect((await looks([budget("Daily", { crossed_warn_at: [0.8] })], "warn"))?.[0]).toBe("budget-chip warning");
  expect(await looks([])).toBeNull();
  expect(await looks([DAILY], "always", "Monthly")).toBeNull();
});

test("with Claude plan limits the chip shows each window, the account's name, in warn mode only the windows that warn, and nothing once usage is off", async () => {
  let plan: unknown;
  app.answer((request) => request["name"] === "usage" ? report([budget("Daily")], plan) : undefined);
  const looks = async (next: unknown, usage = "always") => {
    plan = next;
    await shown(usage);
    const view = await chip(await chrome());
    const seen = view.plan();
    await view.unmount();
    return seen;
  };
  const FIVE = limit("five_hour");
  const WEEK = limit("seven_day", { percent_used: 1.25, over_limit: true, status: "over_limit" });
  expect(await looks(plans([FIVE, WEEK], { account: "work" }))).toEqual([
    "work: Claude 5-hour limit: 42% used · Claude weekly limit: 125% used", ["budget-chip-window ", "5h 42%", "42%"], ["budget-chip-window warning", "7d 125%", "100%"],
  ]);
  expect((await looks(plans([FIVE])))?.[0]).toBe("Claude 5-hour limit: 42% used");
  expect(await looks(plans([FIVE, WEEK]), "warn")).toEqual(["Claude weekly limit: 125% used", ["budget-chip-window warning", "7d 125%", "100%"]]);
  expect(await looks(plans([FIVE]), "warn")).toBeNull();
  const HALF = limit("seven_day", { percent_used: 0.55, limit_at: 0.5, over_limit: true, status: "over_limit", action: "pause_wakes" });
  expect([await looks(plans([HALF])), await looks(plans([HALF]), "warn")], "half a week left, though wakes are paused").toEqual([["Claude weekly limit: 55% used", ["budget-chip-window ", "7d 55%", "55%"]], null]);
  await shown("always");
  const view = await chip(await chrome());
  await shown("off");
  expect(view.plan()).toBeNull();
});

test("with agy's limits for the chat model the chip shows each of their windows, named by the models they cover", async () => {
  app.answer((request) => request["name"] === "usage" ? report([budget("Daily")], undefined, { updated_at: DAY, groups: [{ name: "Gemini Models", windows: [limit("five_hour"), limit("seven_day", { percent_used: 0.9, crossed_warn_at: [0.8], status: "warning" })] }] }) : undefined);
  await shown("always");
  const view = await chip(await chrome());
  expect(view.plan()).toEqual([
    "agy Gemini Models 5-hour limit: 42% used · agy Gemini Models weekly limit: 90% used", ["budget-chip-window ", "5h 42%", "42%"], ["budget-chip-window warning", "7d 90%", "90%"],
  ]);
  await view.unmount();
});

test("with several agy logins the chip names the one whose limits it shows", async () => {
  app.answer((request) => request["name"] === "usage" ? report([], undefined, { updated_at: DAY, account: "ada@example.com", groups: [{ name: "Gemini Models", windows: [limit("seven_day")] }] }) : undefined);
  await shown("always");
  const view = await chip(await chrome());
  expect(view.plan()?.[0]).toBe("ada@example.com: agy Gemini Models weekly limit: 42% used");
  await view.unmount();
});

test("the chip opens the usage settings", async () => {
  const { navigate } = await import("../../src/browser/app/route.ts");
  app.restores.push(() => { navigate({ view: "chat" }); });
  app.answer((request) => request["name"] === "usage" ? report([budget("Daily")]) : undefined);
  await shown("always");
  const view = await chip(await chrome());
  await click(view.found());
  expect(location.hash).toBe("#settings/usage");
});

test("the chip keeps only the newest answer, and forgets the budgets and plan when asking again fails", async () => {
  await shown("always");
  let answer: () => unknown = () => HOLD;
  const waiting: Record<string, unknown>[] = [];
  app.answer((request) => {
    if (request["name"] !== "usage") return undefined;
    const given = answer();
    if (given === HOLD) waiting.push(request);
    return given;
  });
  const view = await chip(await chrome());
  answer = () => report([budget("Daily")]);
  await view.rerender(await chrome({ spendingRequestsFinished: 1 }));
  const stale = waiting.shift();
  await acting(async () => {
    app.socket().receive({ type: "command_output", rid: stale?.["rid"], name: "usage", data: report([budget("Weekly")]) });
    app.socket().receive({ type: "request_finished", rid: stale?.["rid"], outcome: "completed" });
    await Bun.sleep(5);
  });
  expect(view.budget()?.[2]).toBe("Daily 25% · $0.50");

  answer = () => { throw new Error("the ledger is busy"); };
  await view.rerender(await chrome({ spendingRequestsFinished: 2 }));
  expect(view.budget()).toBeNull();
  answer = () => report([], plans([limit("five_hour")]));
  await view.rerender(await chrome({ spendingRequestsFinished: 3 }));
  expect(view.plan()?.[0]).toBe("Claude 5-hour limit: 42% used");
  answer = () => { throw new Error("the ledger is busy"); };
  await view.rerender(await chrome({ spendingRequestsFinished: 4 }));
  expect(view.plan()).toBeNull();
});
