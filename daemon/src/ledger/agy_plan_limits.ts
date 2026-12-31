import type { Database } from "bun:sqlite";

import { AGY_ACCOUNT_REFRESH_MS, agyAccount, agyAccountReading, agyLoginAmongSeveral, refreshAgyAccount } from "../llm/agy_account.ts";
import type { AgyAccount } from "../llm/providers/agy_usage.ts";
import type { SidecarRequest } from "../llm/types.ts";
import type { AgyPlanGroup, AgyPlanLimitsReport, PlanWindow } from "../protocol/operations.ts";
import { required } from "../util/required.ts";
import { actionBlocks, type BudgetOptions, type CallBlock, type UsageConfig } from "./budget.ts";
import { claudePlanInstant, planLimitBlock, planLimitOf, planLimitWarnings, type PlanLimitWarningEvent } from "./plan_limits.ts";
import { toRfc3339, zoneFor } from "./zoned.ts";

export const AGY_PLAN_REFRESH_MS = 5 * 60 * 1000;

const WINDOW_ORDER: readonly PlanWindow[] = ["five_hour", "seven_day"];

const WINDOW_NAMES: Record<PlanWindow, string> = {
  five_hour: "5-hour limit",
  seven_day: "weekly limit",
};

const NOT_A_FAMILY: ReadonlySet<string> = new Set(["models", "and"]);

export function agyPlanWindow(label: string): PlanWindow | undefined {
  if (/\bweekly\b/i.test(label)) return "seven_day";
  return /\b(five|5)[\s-]hour\b/i.test(label) ? "five_hour" : undefined;
}

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "");
}

export function agyGroupCovers(group: string, model: string): boolean {
  const named = new Set(words(model));
  return words(group).some((word) => !NOT_A_FAMILY.has(word) && named.has(word));
}

export function agyLimitName(group: string, window: PlanWindow): string {
  return `agy ${group} ${WINDOW_NAMES[window]}`;
}

function groupsOf(account: AgyAccount, config: UsageConfig | undefined, now: number): AgyPlanGroup[] {
  const groups: AgyPlanGroup[] = [];
  for (const limit of account.limits) {
    const window = agyPlanWindow(limit.label);
    if (window === undefined) continue;
    const reading = { percent_used: Math.max(0, 100 - limit.percentLeft) / 100, resets_at: claudePlanInstant(limit.resetsAt) };
    let group = groups.find((known) => known.name === limit.group);
    if (group === undefined) {
      group = { name: limit.group, windows: [] };
      groups.push(group);
    }
    group.windows.push(required(planLimitOf(window, reading, config, now)));
  }
  for (const group of groups) group.windows.sort((a, b) => WINDOW_ORDER.indexOf(a.window) - WINDOW_ORDER.indexOf(b.window));
  return groups;
}

export function agyPlanLimitsReport(config: UsageConfig | undefined, now: number = Date.now(), model?: string): AgyPlanLimitsReport | undefined {
  const reading = agyAccount();
  if (reading?.account.signedIn !== true) return undefined;
  const groups = groupsOf(reading.account, config, now);
  const covering = model === undefined ? [] : groups.filter((group) => agyGroupCovers(group.name, model));
  const shown = covering.length === 0 ? groups : covering;
  const account = agyLoginAmongSeveral();
  return shown.length === 0 ? undefined : { updated_at: toRfc3339(reading.checkedAt), ...(account === undefined ? {} : { account }), groups: shown };
}

export async function currentAgyPlanLimits(config: UsageConfig | undefined, now: number, model?: string): Promise<AgyPlanLimitsReport | undefined> {
  const underway = agyAccountReading();
  const refresh = refreshAgyAccount(AGY_ACCOUNT_REFRESH_MS, now);
  if (underway || agyAccount() === undefined) await refresh;
  return agyPlanLimitsReport(config, now, model);
}

export function agyPlanBlockFor(request: SidecarRequest, now: number = Date.now()): CallBlock | undefined {
  const context = request.context;
  if (request.sdk !== "agy" || context === undefined) return undefined;
  const zone = zoneFor(context.usage?.timezone ?? "local");
  for (const group of agyPlanLimitsReport(context.usage, now, request.model)?.groups ?? []) {
    const limit = group.windows.findLast((item) => item.over_limit && actionBlocks(item.action, context));
    if (limit !== undefined) return planLimitBlock(agyLimitName(group.name, limit.window), "agy", limit, zone);
  }
  return undefined;
}

export function newlyCrossedAgyPlanLimitWarnings(
  db: Database,
  config: UsageConfig | undefined,
  now: number,
  model: string,
  opts: BudgetOptions = {},
): PlanLimitWarningEvent[] {
  const groups = agyPlanLimitsReport(config, now, model)?.groups ?? [];
  const limits = groups.flatMap((group) => group.windows.map((limit) => ({ name: agyLimitName(group.name, limit.window), limit })));
  return planLimitWarnings(db, limits, "agy", now, opts);
}
