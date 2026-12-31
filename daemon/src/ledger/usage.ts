import { shoreLog } from "../log.ts";
import type { AgyPlanLimitsReport, ClaudePlanLimitsReport, UsageCallAttempts, UsageRateLimitReading, UsageResult } from "../protocol/operations.ts";

import type { Database } from "bun:sqlite";

import {
  budgetStatuses,
  narrowestBudgetWindow,
  type BudgetOptions,
  type UsageConfig,
} from "./budget.ts";
import { reconstructState } from "../cache/tracker.ts";
import { catalogId, type PricingEngine } from "./pricing.ts";
import {
  activeAnthropicCharacters,
  allCostRows,
  exportTsv,
  nullCostRows,
  anomalyCounts,
  cacheCoverage,
  costSourceTotals,
  queryAnomalies,
  updateCosts,
  usageSummary,
  usageSummaryBy,
  isUsageDimension,
  USAGE_DIMENSIONS,
  warmStreak,
  type QueryFilter,
} from "./query.ts";
import { cacheTtlSeconds, ledgerFor } from "./record.ts";
import {
  CLAUDE_PLAN_REPORT_REFRESH_MS,
  claudePlanLimitsReport,
  claudePlanLimitsKnown,
  refreshClaudePlanLimits,
} from "./plan_limits.ts";
import { currentAgyPlanLimits } from "./agy_plan_limits.ts";
import type { Ledger } from "./store.ts";
import type { NanoGptSubscriptionState } from "../llm/nanogpt_subscription.ts";
import {
  daysFromMonday,
  DAY_MS,
  HOUR_MS,
  naiveFrom,
  naiveInZone,
  partsOf,
  resolveInZone,
  toRfc3339,
  zoneFor,
  asNaive,
  type Naive,
} from "./zoned.ts";

const UNSAID_CACHE_TTL_SECS = 3600;

const ANOMALY_LOOKBACK = "7d";

export interface UsageRequest {
  ledger: string;
  nanoGptSubscription?: () => NanoGptSubscriptionState | undefined;
  args?: Record<string, unknown> | undefined;
  usage?: UsageConfig | undefined;
  rateLimits?: () => UsageRateLimitReading[];
  claudePlanLimits?: boolean;
  agyPlanLimits?: { model?: string };
}

export interface UsageOptions extends BudgetOptions {
  now?: number;
}

type CalendarWindow = "day" | "week" | "month";

function calendarStartNaive(naive: Naive, window: CalendarWindow): Naive {
  const { year, month, day } = partsOf(naive);
  const midnight = naiveFrom(year, month, day, 0);
  switch (window) {
    case "day":
      return midnight;
    case "week":
      return asNaive(midnight - daysFromMonday(naive) * DAY_MS);
    case "month":
      return naiveFrom(year, month, 1, 0);
  }
}

export function weekOf(instant: number, timezone: string, opts: UsageOptions = {}): string {
  return new Date(calendarStartNaive(naiveInZone(instant, zoneFor(timezone, opts.localZone)), "week")).toISOString().slice(0, 10);
}

function calendarStart(
  now: number,
  window: CalendarWindow,
  timezone: string,
  opts: UsageOptions,
): number {
  const zone = zoneFor(timezone, opts.localZone);
  return resolveInZone(calendarStartNaive(naiveInZone(now, zone), window), zone);
}

type RelativeUnit = "h" | "d" | "w" | "M";

const RELATIVE_UNIT_MS: Readonly<Record<RelativeUnit, number>> = {
  h: HOUR_MS,
  d: DAY_MS,
  w: 7 * DAY_MS,
  M: 30 * DAY_MS,
};

const RELATIVE_PERIOD = /^([+-]?\d+)([hdwM])\2*$/;

const PERIOD_FORMS = "today, week, month, all, or a count like 4h, 7d, 2w, 1M";

export class UsageArgumentError extends Error {}

export function parseLastPeriod(
  last: string,
  now: number,
  timezone: string,
  opts: UsageOptions = {},
): string | undefined {
  switch (last) {
    case "today":
      return toRfc3339(calendarStart(now, "day", timezone, opts));
    case "week":
    case "this_week":
      return toRfc3339(calendarStart(now, "week", timezone, opts));
    case "month":
    case "this_month":
      return toRfc3339(calendarStart(now, "month", timezone, opts));
    default:
      break;
  }
  const match = RELATIVE_PERIOD.exec(last);
  if (match === null) {
    return undefined;
  }
  const count = Number(match[1]);
  const unitMs = RELATIVE_UNIT_MS[match[2] as RelativeUnit];
  return Number.isSafeInteger(count) ? toRfc3339(now - count * unitMs) : undefined;
}

function str(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === "string" ? v : undefined;
}

function flag(args: Record<string, unknown>, key: string): boolean {
  return args[key] === true;
}

function buildFilter(
  args: Record<string, unknown>,
  timezone: string,
  opts: UsageOptions,
  now: number,
  config: UsageConfig,
): { filter: QueryFilter; last: string; periodSince: string | undefined } {
  const requested = str(args, "last");
  const budgetWindow =
    requested === undefined ? narrowestBudgetWindow(config, now, opts) : undefined;
  const last = requested ?? (budgetWindow === undefined ? "today" : "budget");
  const since =
    budgetWindow === undefined
      ? parseLastPeriod(last, now, timezone, opts)
      : toRfc3339(budgetWindow.start);
  if (requested !== undefined && requested !== "all" && since === undefined) {
    throw new UsageArgumentError(
      `unknown usage period '${requested}' (expected ${PERIOD_FORMS})`,
    );
  }

  const scoped = {
    character: str(args, "character"),
    provider: str(args, "provider"),
    api_key_name: str(args, "api_key"),
    model: str(args, "model"),
    call_type: str(args, "call_type"),
  };
  return {
    filter: { since, ...scoped },
    last,
    periodSince: budgetWindow === undefined ? undefined : since,
  };
}

export async function usageReport(
  request: UsageRequest,
  opts: UsageOptions = {},
): Promise<UsageResult> {
  const ledger = openOrThrow(request.ledger);
  const db = ledger.database;
  const args = request.args ?? {};
  const config = request.usage ?? {};
  const now = opts.now ?? Date.now();
  const timezone = config.timezone ?? "local";
  const { filter, last, periodSince } = buildFilter(args, timezone, opts, now, config);

  if (flag(args, "budget")) {
    const plan = request.claudePlanLimits === true ? currentClaudePlanLimits(config, now) : undefined;
    const agy = request.agyPlanLimits === undefined ? undefined : await currentAgyPlanLimits(config, now, request.agyPlanLimits.model);
    return budgetPayload(db, config, now, opts, plan, agy);
  }
  if (flag(args, "export_tsv")) {
    return { mode: "tsv", data: exportTsv(db, filter) };
  }
  if (flag(args, "export_csv")) {
    return { mode: "csv", data: tsvToCsv(exportTsv(db, filter)) };
  }
  const dimension = str(args, "group_by");
  if (dimension !== undefined) {
    if (!isUsageDimension(dimension)) {
      throw new UsageArgumentError(
        `unknown usage dimension '${dimension}' (expected one of ${USAGE_DIMENSIONS.join(", ")})`,
      );
    }
    return {
      mode: "summary_by",
      dimension,
      period: last,
      ...(periodSince === undefined ? {} : { period_since: periodSince }),
      summary: usageSummaryBy(db, filter, dimension),
    };
  }
  if (flag(args, "anomalies")) {
    return anomaliesPayload(db, filter, str(args, "last") ?? ANOMALY_LOOKBACK, timezone, opts, now);
  }
  return summaryPayload(
    db,
    config,
    filter,
    last,
    periodSince,
    timezone,
    opts,
    now,
    request.rateLimits?.() ?? [],
    request.nanoGptSubscription?.(),
    claudePlanLimitsKnown() ? currentClaudePlanLimits(config, now) : undefined,
    request.agyPlanLimits === undefined ? undefined : await currentAgyPlanLimits(config, now),
  );
}

function currentClaudePlanLimits(config: UsageConfig, now: number): ClaudePlanLimitsReport | undefined {
  void refreshClaudePlanLimits(CLAUDE_PLAN_REPORT_REFRESH_MS, now);
  return claudePlanLimitsReport(config, now);
}

function budgetPayload(
  db: Database,
  config: UsageConfig,
  now: number,
  opts: UsageOptions,
  claudePlanLimits: ClaudePlanLimitsReport | undefined,
  agyPlanLimits: AgyPlanLimitsReport | undefined,
): Extract<UsageResult, { mode: "budget" }> {
  return {
    mode: "budget",
    timezone: config.timezone ?? "local",
    budgets: budgetStatuses(db, config, now, opts),
    call_attempts: callAttemptStatus(db),
    ...(claudePlanLimits === undefined ? {} : { claude_plan_limits: claudePlanLimits }),
    ...(agyPlanLimits === undefined ? {} : { agy_plan_limits: agyPlanLimits }),
  };
}

function tsvToCsv(tsv: string): string {
  return tsv
    .split("\n")
    .map((line) =>
      line
        .split("\t")
        .map((f) =>
          /[",\n]/.test(f) ? `"${f.replaceAll('"', '""')}"` : f,
        )
        .join(","),
    )
    .join("\n");
}

function anomaliesPayload(
  db: Database,
  filter: QueryFilter,
  period: string,
  timezone: string,
  opts: UsageOptions,
  now: number,
): Extract<UsageResult, { mode: "anomalies" }> {
  return {
    mode: "anomalies",
    period,
    anomalies: queryAnomalies(db, { ...filter, since: parseLastPeriod(period, now, timezone, opts) }).map((r) => ({
      ts: r.ts,
      character: r.character,
      model: r.model,
      call_type: r.call_type,
      anomaly: r.cache_anomaly,
      cache_read_tokens: r.cache_read_tokens,
      cache_write_tokens: r.cache_write_tokens,
    })),
  };
}

function summaryPayload(
  db: Database,
  config: UsageConfig,
  filter: QueryFilter,
  last: string,
  periodSince: string | undefined,
  timezone: string,
  opts: UsageOptions,
  now: number,
  rateLimits: UsageRateLimitReading[],
  nanoGptSubscription: NanoGptSubscriptionState | undefined,
  claudePlanLimits: ClaudePlanLimitsReport | undefined,
  agyPlanLimits: AgyPlanLimitsReport | undefined,
): Extract<UsageResult, { mode: "summary" }> {
  const cacheHealth = activeAnthropicCharacters(db, filter).map(([character, lastRow]) => ({
    character,
    state: reconstructState(
      lastRow.ts,
      lastRow.cache_read_tokens,
      cacheTtlSeconds(lastRow.cache_ttl ?? undefined) ?? UNSAID_CACHE_TTL_SECS,
      now,
    ),
    streak: warmStreak(db, character),
  }));

  const anomalyFilter: QueryFilter = {
    since: parseLastPeriod(ANOMALY_LOOKBACK, now, timezone, opts),
  };

  return {
    mode: "summary",
    period: last,
    ...(periodSince === undefined ? {} : { period_since: periodSince }),
    timezone,
    summary: usageSummary(db, filter),
    cache_health: cacheHealth,
    anomaly_count_7d: queryAnomalies(db, anomalyFilter).length,
    anomaly_counts_7d: anomalyCounts(db, anomalyFilter),
    cache_coverage: cacheCoverage(db, filter),
    cost_sources: costSourceTotals(db, filter),
    rate_limits: rateLimits,
    nanogpt_subscription: nanoGptSubscription ?? null,
    call_attempts: callAttemptStatus(db),
    budgets: budgetStatuses(db, config, now, opts),
    claude_plan_limits: claudePlanLimits ?? null,
    agy_plan_limits: agyPlanLimits ?? null,
  };
}

function callAttemptStatus(db: Database): UsageCallAttempts {
  const rows = db.query(
    `SELECT status, COUNT(*) AS count, COALESCE(SUM(estimated_cost), 0) AS estimated
       FROM call_attempts
      WHERE status IN ('pending', 'unresolved')
      GROUP BY status`,
  ).all() as Array<{ status: string; count: number; estimated: number }>;
  let pending = 0;
  let unresolved = 0;
  let estimated = 0;
  for (const row of rows) {
    if (row.status === "pending") pending += row.count;
    if (row.status === "unresolved") unresolved += row.count;
    estimated += row.estimated;
  }
  return { pending, unresolved, estimated_cost_at_risk: estimated };
}

export interface CostBackfill {
  updated: number;
  total: number;
  failures: { model: string; reason: string }[];
}

async function backfillMissingCosts(
  db: Database,
  pricing: PricingEngine,
  force: boolean,
): Promise<CostBackfill> {
  const rows = force ? allCostRows(db) : nullCostRows(db);
  const failures: CostBackfill["failures"] = [];
  const models = new Map(rows.map((row) => [`${row.provider}/${row.model}`, row] as const));
  for (const [model, row] of models) {
    if ((await pricing.getOrFetch(row.provider, row.model)) === undefined) {
      failures.push({ model, reason: `no pricing data for ${catalogId(row.provider, row.model)}` });
    }
  }

  let updated = 0;
  for (const row of rows) {
    const cost = pricing.cost({
      provider: row.provider,
      model: row.model,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cache_read_tokens: row.cache_read_tokens,
      cache_write_tokens: row.cache_write_tokens,
      cache_ttl: row.cache_ttl ?? undefined,
    });
    if (cost === undefined) {
      continue;
    }
    try {
      updateCosts(db, row.id, cost);
      updated += 1;
    } catch (e) {
      shoreLog.warn(`shore: could not update costs for row ${row.id}: ${String(e)}`);
    }
  }

  return { updated, total: rows.length, failures };
}

function openOrThrow(path: string): Ledger {
  const ledger = ledgerFor(path);
  if (ledger === null) {
    throw new Error(`cannot open ledger at ${path}`);
  }
  return ledger;
}

export async function backfillLedgerCosts(
  ledgerPath: string,
  force = false,
): Promise<CostBackfill> {
  const ledger = ledgerFor(ledgerPath);
  if (ledger === null) return { updated: 0, total: 0, failures: [] };
  const backfill = await backfillMissingCosts(ledger.database, ledger.pricing, force);
  ledger.pricing.dropExpired();
  return backfill;
}
