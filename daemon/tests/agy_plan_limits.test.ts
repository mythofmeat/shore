import { afterEach, expect, test } from "bun:test";

import {
  agyGroupCovers,
  agyLimitName,
  agyPlanBlockFor,
  agyPlanLimitsReport,
  agyPlanWindow,
  currentAgyPlanLimits,
  newlyCrossedAgyPlanLimitWarnings,
} from "../src/ledger/agy_plan_limits.ts";
import type { UsageConfig } from "../src/ledger/budget.ts";
import { planCallOf } from "../src/ledger/plan_limits.ts";
import { budgetBlockFor } from "../src/ledger/gate.ts";
import { Ledger } from "../src/ledger/store.ts";
import { agyAccountReading, configureAgyAccount, refreshAgyAccount } from "../src/llm/agy_account.ts";
import type { AgyLoginState } from "../src/llm/providers/agy_accounts.ts";
import type { AgyLogins } from "../src/llm/providers/agy_connection.ts";
import type { AgyAccount, AgyLimit } from "../src/llm/providers/agy_usage.ts";
import type { SidecarRequest } from "../src/llm/types.ts";
import type { PlanLimit, PlanWindow } from "../src/protocol/operations.ts";
import { required } from "../src/util/required.ts";

const T = Date.parse("2026-12-08T12:00:00Z");
const HOUR = 3_600_000;
const IN_AN_HOUR = "2026-12-08T13:00:00Z";
const IN_A_WEEK = "2026-12-14T12:40:42Z";

const BLOCKING: UsageConfig = {
  timezone: "utc",
  plan_limits: {
    five_hour: { warn_fractions: [0.5], limit_fraction: 0.9, limit_action: "block" },
    seven_day: { warn_fractions: [0.8, 0.95], limit_fraction: 1, limit_action: "pause_background" },
  },
};

const ledgers: Ledger[] = [];

afterEach(() => {
  configureAgyAccount();
  for (const ledger of ledgers.splice(0)) ledger.close();
});

function limit(group: string, label: string, percentLeft: number, resetsAt: string | undefined): AgyLimit {
  return { group, label, percentLeft, resetsAt };
}

const SIGNED_IN: AgyAccount = {
  signedIn: true,
  detail: "",
  limits: [
    limit("Gemini Models", "Weekly Limit Remaining", 43, IN_A_WEEK),
    limit("Gemini Models", "Five Hour Limit Remaining", 86, IN_AN_HOUR),
    limit("Claude and GPT models", "Weekly Limit Remaining", 100, "1970-01-01T00:00:00Z"),
    limit("Claude and GPT models", "Five Hour Limit Remaining", 100, "1970-01-01T00:00:00Z"),
  ],
};

async function read(account: AgyAccount, now = T): Promise<void> {
  configureAgyAccount(() => Promise.resolve(account));
  await refreshAgyAccount(0, now);
}

function level(window: PlanWindow, percent_used: number, resets_at: string | null, extra: Partial<PlanLimit> = {}): PlanLimit {
  return { window, percent_used, resets_at, status: "ok", warning_thresholds: [0.8, 0.95], crossed_warn_at: [], limit_at: 1, action: "pause_background", over_limit: false, ...extra };
}

test("a reply is on a plan when it runs on Claude's subscription or on agy, and on no plan otherwise", () => {
  expect([
    planCallOf({ sdk: "claude_agent", model: "claude-opus-5-5" }),
    planCallOf({ sdk: "agy", model: "gemini-4-carbon" }),
    planCallOf({ sdk: "anthropic", model: "claude-opus-5-5" }),
  ]).toStrictEqual([{ sdk: "claude_agent", model: "claude-opus-5-5" }, { sdk: "agy", model: "gemini-4-carbon" }, undefined]);
});

test("agy's limit names map to the 5-hour and weekly windows, and anything else is no window", () => {
  expect(["Weekly Limit Remaining", "Five Hour Limit Remaining", "5-Hour Limit Remaining", "5 hour", "weekly", "Daily Limit Remaining", "Biweekly Limit", "Fivehour Limit", "15-Hour Limit"].map(agyPlanWindow)).toStrictEqual([
    "seven_day", "five_hour", "five_hour", "five_hour", "seven_day", undefined, undefined, undefined, undefined,
  ]);
});

test("a group of agy's limits covers a model when the model's id names one of the group's families", () => {
  expect([
    agyGroupCovers("Gemini Models", "gemini-4-carbon"),
    agyGroupCovers("Gemini Models", "gemini-pro-orchestrator-neon"),
    agyGroupCovers("Claude and GPT models", "claude-opus-5-5"),
    agyGroupCovers("Claude and GPT models", "gpt-6"),
    agyGroupCovers("GEMINI", "Gemini-4"),
    agyGroupCovers("Gemini Models", "claude-opus-5-5"),
    agyGroupCovers("Claude and GPT models", "models-and-more"),
    agyGroupCovers("Gemini Models", "geminis"),
  ]).toStrictEqual([true, true, true, true, true, false, false, false]);
  expect([agyLimitName("Gemini Models", "five_hour"), agyLimitName("Claude and GPT models", "seven_day")]).toStrictEqual([
    "agy Gemini Models 5-hour limit",
    "agy Claude and GPT models weekly limit",
  ]);
});

test("agy's limits report each group's windows as shares used, 5-hour first, and a window whose reset has passed as unused", async () => {
  expect(agyPlanLimitsReport(undefined, T)).toBeUndefined();
  await read(SIGNED_IN, T - HOUR);
  expect(agyPlanLimitsReport(undefined, T)).toStrictEqual({
    updated_at: "2026-12-08T11:00:00+00:00",
    groups: [
      { name: "Gemini Models", windows: [level("five_hour", 0.14, "2026-12-08T13:00:00+00:00"), level("seven_day", 0.57, "2026-12-14T12:40:42+00:00")] },
      { name: "Claude and GPT models", windows: [level("five_hour", 0, null), level("seven_day", 0, null)] },
    ],
  });
  expect(agyPlanLimitsReport(undefined, T + 2 * HOUR)?.groups[0]?.windows[0]).toStrictEqual(level("five_hour", 0, null));
});

test("agy's limits name the login they are for once there are several to tell apart", async () => {
  const login = (name: string, inUse: boolean): AgyLoginState => ({ id: name, name, inUse, next: false, signedIn: true });
  const named = async (...logins: AgyLoginState[]): Promise<unknown[]> => {
    configureAgyAccount(() => Promise.resolve(SIGNED_IN), { logins } as unknown as AgyLogins);
    await refreshAgyAccount(0, T);
    const report = required(agyPlanLimitsReport(undefined, T));
    return ["account" in report, report.account, report.groups.length];
  };
  expect(await named(login("ada", true), login("work", false))).toStrictEqual([true, "ada", 2]);
  expect(await named(login("ada", true))).toStrictEqual([false, undefined, 2]);
});

test("agy's limits for a model are its own group's, or every group when no group names the model", async () => {
  await read(SIGNED_IN);
  expect(agyPlanLimitsReport(undefined, T, "gemini-4-carbon")?.groups.map((group) => group.name)).toStrictEqual(["Gemini Models"]);
  expect(agyPlanLimitsReport(undefined, T, "claude-sonnet-5-5")?.groups.map((group) => group.name)).toStrictEqual(["Claude and GPT models"]);
  expect(agyPlanLimitsReport(undefined, T, "orchestrator-x")?.groups.map((group) => group.name)).toStrictEqual(["Gemini Models", "Claude and GPT models"]);
});

test("agy's limits apply the plan limit policy, ignore a limit of no known window, and count a share left over 100% as none used", async () => {
  await read({ signedIn: true, detail: "", limits: [
    limit("Gemini Models", "Weekly Limit Remaining", 1, IN_A_WEEK),
    limit("Gemini Models", "Daily Limit Remaining", 0, IN_AN_HOUR),
    limit("Gemini Models", "Five Hour Limit Remaining", 120, undefined),
    limit("Other", "Monthly Limit Remaining", 0, IN_AN_HOUR),
  ] });
  expect(agyPlanLimitsReport(BLOCKING, T)?.groups).toStrictEqual([{
    name: "Gemini Models",
    windows: [
      level("five_hour", 0, null, { warning_thresholds: [0.5], limit_at: 0.9, action: "block" }),
      level("seven_day", 0.99, "2026-12-14T12:40:42+00:00", { status: "warning", crossed_warn_at: [0.8, 0.95] }),
    ],
  }]);
});

test("agy reports no limits when it isn't signed in, couldn't tell, or reported none", async () => {
  for (const account of [
    { signedIn: false, detail: "agy is not signed in to a Google account", limits: SIGNED_IN.limits },
    { signedIn: undefined, detail: "`agy usage` failed: exit code 1", limits: SIGNED_IN.limits },
    { signedIn: true, detail: "", limits: [] },
  ]) {
    await read(account);
    expect(agyPlanLimitsReport(undefined, T)).toBeUndefined();
  }
});

test("a report waits for agy's first reading and for a reading already under way, but not for one it starts itself", async () => {
  const answers: ((account: AgyAccount) => void)[] = [];
  configureAgyAccount(() => new Promise((resolve) => { answers.push(resolve); }));
  const first = currentAgyPlanLimits(undefined, T, "gemini-4-carbon");
  expect([answers.length, agyAccountReading()]).toStrictEqual([1, true]);
  answers[0]?.(SIGNED_IN);
  expect((await first)?.groups.map((group) => group.name)).toStrictEqual(["Gemini Models"]);
  expect(agyAccountReading()).toBe(false);

  expect((await currentAgyPlanLimits(undefined, T + 30_000))?.updated_at).toBe("2026-12-08T12:00:00+00:00");
  expect(answers.length).toBe(1);

  const stale = await currentAgyPlanLimits(undefined, T + 2 * 60_000);
  expect([stale?.updated_at, answers.length, agyAccountReading()]).toStrictEqual(["2026-12-08T12:00:00+00:00", 2, true]);
  const underway = currentAgyPlanLimits(undefined, T + 2 * 60_000);
  answers[1]?.({ signedIn: true, detail: "", limits: [limit("Gemini Models", "Weekly Limit Remaining", 10, IN_A_WEEK)] });
  expect((await underway)?.groups).toStrictEqual([{ name: "Gemini Models", windows: [level("seven_day", 0.9, "2026-12-14T12:40:42+00:00", { status: "warning", crossed_warn_at: [0.8] })] }]);
  expect(answers.length).toBe(2);
});

function agyCall(context: Partial<NonNullable<SidecarRequest["context"]>> | undefined, model = "gemini-4-carbon", sdk: SidecarRequest["sdk"] = "agy"): SidecarRequest {
  return {
    sdk, model, api_key: "", max_tokens: 1, reasoning_replay: "all", messages: [],
    ...(context === undefined ? {} : { context: { character: "ada", call_type: "message", thinking_enabled: false, usage: BLOCKING, ...context } }),
  };
}

test("an agy call over a limit of its models' group that blocks is refused, naming the limit and when it resets", async () => {
  await read({ signedIn: true, detail: "", limits: [
    limit("Gemini Models", "Five Hour Limit Remaining", 5, IN_AN_HOUR),
    limit("Claude and GPT models", "Five Hour Limit Remaining", 50, IN_AN_HOUR),
    limit("Claude and GPT models", "Weekly Limit Remaining", 0, IN_A_WEEK),
  ] });
  expect(agyPlanBlockFor(agyCall({}), T)).toStrictEqual({
    budget_name: "agy Gemini Models 5-hour limit",
    scope: "plan",
    reset_at: "2026-12-08T13:00:00+00:00",
    message: 'Shore plan limit "agy Gemini Models 5-hour limit" is at 95% (limit 90%, agy calls blocked); resets at 2026-12-08T13:00:00+00:00',
    summary: "agy Gemini Models 5-hour limit is at 95% (limit 90%, agy calls blocked); resets 2026-12-08 01:00 PM",
  });
  expect(agyPlanBlockFor(agyCall({}, "claude-opus-5-5"), T)).toBeUndefined();
  expect(agyPlanBlockFor(agyCall({ call_type: "wake" }, "claude-opus-5-5"), T)?.budget_name).toBe("agy Claude and GPT models weekly limit");
  expect(agyPlanBlockFor(agyCall(undefined), T)).toBeUndefined();
  expect(agyPlanBlockFor(agyCall({}, "gemini-4-carbon", "claude_agent"), T)).toBeUndefined();
  expect(agyPlanBlockFor(agyCall({ usage: { timezone: "utc" } }), T)).toBeUndefined();
  expect(budgetBlockFor(agyCall({}), T)?.budget_name).toBe("agy Gemini Models 5-hour limit");
});

test("an agy call held back by both limits of its models' group is told of the weekly one, which lasts longest", async () => {
  await read({ signedIn: true, detail: "", limits: [
    limit("Gemini Models", "Five Hour Limit Remaining", 0, IN_AN_HOUR),
    limit("Gemini Models", "Weekly Limit Remaining", 0, IN_A_WEEK),
    limit("Claude and GPT models", "Weekly Limit Remaining", 0, IN_A_WEEK),
  ] });
  expect(agyPlanBlockFor(agyCall({ call_type: "wake" }), T)?.budget_name).toBe("agy Gemini Models weekly limit");
  expect(agyPlanBlockFor(agyCall({}), T)?.budget_name, "the weekly one lets messages through").toBe("agy Gemini Models 5-hour limit");
});

test("agy plan limit warnings fire once per threshold per window, for the reply's models only, and say what the limit does once over it", async () => {
  const ledger = Ledger.create(":memory:");
  ledgers.push(ledger);
  await read({ signedIn: true, detail: "", limits: [
    limit("Gemini Models", "Five Hour Limit Remaining", 15, IN_AN_HOUR),
    limit("Claude and GPT models", "Five Hour Limit Remaining", 0, IN_AN_HOUR),
  ] });
  expect(newlyCrossedAgyPlanLimitWarnings(ledger.database, undefined, T, "gemini-4-carbon", { localZone: "UTC" })).toStrictEqual([{
    window: "five_hour",
    limit: "agy Gemini Models 5-hour limit",
    message: "agy Gemini Models 5-hour limit is at 85%; resets at 2026-12-08 01:00 PM.",
    percent_used: 0.85,
    crossed_warn_at: [0.8],
    limit_at: 1,
    over_limit: false,
    resets_at: "2026-12-08T13:00:00+00:00",
    resets_at_display: "2026-12-08 01:00 PM",
  }]);
  expect(newlyCrossedAgyPlanLimitWarnings(ledger.database, undefined, T, "gemini-4-carbon", { localZone: "UTC" })).toStrictEqual([]);
  expect(newlyCrossedAgyPlanLimitWarnings(ledger.database, BLOCKING, T, "claude-opus-5-5", { localZone: "UTC" }).map((event) => [event.message, event.crossed_warn_at])).toStrictEqual([
    ["agy Claude and GPT models 5-hour limit is at 100% (limit 90%, agy calls blocked); resets at 2026-12-08 01:00 PM.", [0.5, 0.9]],
  ]);
  configureAgyAccount();
  expect(newlyCrossedAgyPlanLimitWarnings(ledger.database, undefined, T, "gemini-4-carbon")).toStrictEqual([]);
});
