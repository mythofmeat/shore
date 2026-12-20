import { Type, type Static } from "typebox";
import { Enum, F64, Nullable, OneOf, Ref, Tagged, Usize } from "../schema.ts";
import { PayloadVersion1 } from "./catalogue.ts";

export const UsageDimension = Enum(["model", "provider", "call_type", "kind", "api_key", "cost_source"]);
export type UsageDimension = Static<typeof UsageDimension>;

export const UsageBudgetPeriod = Enum(["hour", "day", "week", "month"]);
export type UsageBudgetPeriod = Static<typeof UsageBudgetPeriod>;

export const UsageBudgetAction = Enum(["warn", "block", "pause_background", "pause_wakes"]);
export type UsageBudgetAction = Static<typeof UsageBudgetAction>;

export const UsageBudgetLevel = Enum(["ok", "warning", "over_limit"]);
export type UsageBudgetLevel = Static<typeof UsageBudgetLevel>;

export const UsageCacheState = Enum(["cold", "warm"]);
export type UsageCacheState = Static<typeof UsageCacheState>;

export const NanoGptAccountState = Enum(["active", "grace", "inactive"]);
export type NanoGptAccountState = Static<typeof NanoGptAccountState>;

export const PlanWindow = Enum(["five_hour", "seven_day"]);
export type PlanWindow = Static<typeof PlanWindow>;

export const UsageArgs = Type.Object({
  last: Type.Optional(Nullable(Type.String())),
  character: Type.Optional(Nullable(Type.String())),
  provider: Type.Optional(Nullable(Type.String())),
  api_key: Type.Optional(Nullable(Type.String())),
  model: Type.Optional(Nullable(Type.String())),
  call_type: Type.Optional(Nullable(Type.String())),
  group_by: Type.Optional(Nullable(Ref(UsageDimension))),
  budget: Type.Optional(Nullable(Type.Boolean())),
  anomalies: Type.Optional(Nullable(Type.Boolean())),
  export_csv: Type.Optional(Nullable(Type.Boolean())),
  export_tsv: Type.Optional(Nullable(Type.Boolean())),
}, { additionalProperties: false });
export type UsageArgs = Static<typeof UsageArgs>;

export const UsageTotals = Type.Object({
  call_count: Usize(),
  total_input: Usize(),
  total_output: Usize(),
  total_cache_read: Usize(),
  total_cache_write: Usize(),
  total_cost: F64(),
});
export type UsageTotals = Static<typeof UsageTotals>;

export const UsageSummaryRow = Type.Object({ provider: Type.String(), model: Type.String(), ...UsageTotals.properties });
export type UsageSummaryRow = Static<typeof UsageSummaryRow>;

export const GroupedUsageRow = Type.Object({ group: Type.String(), ...UsageTotals.properties });
export type GroupedUsageRow = Static<typeof GroupedUsageRow>;

export const UsageCostSource = Type.Object({ cost_source: Type.String(), calls: Usize(), unpriced_calls: Usize(), total_cost: F64() });
export type UsageCostSource = Static<typeof UsageCostSource>;

export const UsageAnomalyCount = Type.Object({ anomaly: Type.String(), calls: Usize(), cache_write_tokens: Usize() });
export type UsageAnomalyCount = Static<typeof UsageAnomalyCount>;

export const UsageCacheCoverage = Type.Object({
  state: Type.String(),
  reason: Nullable(Type.String()),
  calls: Usize(),
  cache_read_tokens: Usize(),
  cache_write_tokens: Usize(),
});
export type UsageCacheCoverage = Static<typeof UsageCacheCoverage>;

export const UsageCacheHealth = Type.Object({ character: Type.String(), state: Ref(UsageCacheState), streak: Usize() });
export type UsageCacheHealth = Static<typeof UsageCacheHealth>;

export const UsageCallAttempts = Type.Object({ pending: Usize(), unresolved: Usize(), estimated_cost_at_risk: F64() });
export type UsageCallAttempts = Static<typeof UsageCallAttempts>;

export const UsageAnomaly = Type.Object({
  ts: Type.String(),
  character: Type.String(),
  model: Type.String(),
  call_type: Type.String(),
  anomaly: Nullable(Type.String()),
  cache_read_tokens: Usize(),
  cache_write_tokens: Usize(),
});
export type UsageAnomaly = Static<typeof UsageAnomaly>;

export const UsageBudgetFilters = Type.Object({
  character: Nullable(Type.String()),
  provider: Nullable(Type.String()),
  api_key: Nullable(Type.String()),
  model: Nullable(Type.String()),
  call_type: Nullable(Type.String()),
  usage_kind: Type.Array(Type.String()),
});
export type UsageBudgetFilters = Static<typeof UsageBudgetFilters>;

export const UsagePace = Type.Object({
  period: Ref(UsageBudgetPeriod),
  window_start: Type.String(),
  window_end: Type.String(),
  allowance: F64(),
  base_allowance: F64(),
  rollover: F64(),
  debt_adjustment: F64(),
  current_cost: F64(),
  remaining: F64(),
  percent_used: F64(),
  periods_remaining: Usize(),
  status: Ref(UsageBudgetLevel),
  action: Ref(UsageBudgetAction),
  effective_action: Ref(UsageBudgetAction),
  warning_thresholds: Type.Array(F64()),
  crossed_warn_at: Type.Array(F64()),
  over_limit: Type.Boolean(),
});
export type UsagePace = Static<typeof UsagePace>;

export const UsageBudget = Type.Object({
  name: Type.String(),
  period: Ref(UsageBudgetPeriod),
  period_start: Type.String(),
  period_end: Type.String(),
  reset_at: Type.String(),
  timezone: Type.String(),
  current_cost: F64(),
  cost_limit: F64(),
  percent_used: F64(),
  status: Ref(UsageBudgetLevel),
  action: Ref(UsageBudgetAction),
  effective_action: Ref(UsageBudgetAction),
  warning_thresholds: Type.Array(F64()),
  crossed_warn_at: Type.Array(F64()),
  over_limit: Type.Boolean(),
  compaction_allowed_over_budget: Type.Boolean(),
  filters: Ref(UsageBudgetFilters),
  pace: Type.Optional(Ref(UsagePace)),
});
export type UsageBudget = Static<typeof UsageBudget>;

export const RateLimitSnapshot = Type.Object({
  requests_remaining: Type.Optional(F64()),
  requests_limit: Type.Optional(F64()),
  input_tokens_remaining: Type.Optional(F64()),
  input_tokens_limit: Type.Optional(F64()),
  output_tokens_remaining: Type.Optional(F64()),
  output_tokens_limit: Type.Optional(F64()),
  resets_at: Type.Optional(Type.String()),
});
export type RateLimitSnapshot = Static<typeof RateLimitSnapshot>;

export const UsageRateLimitReading = Type.Object({ host: Type.String(), observed_at: Type.String(), ...RateLimitSnapshot.properties });
export type UsageRateLimitReading = Static<typeof UsageRateLimitReading>;

export const NanoGptWeeklyInputTokens = Type.Object({ used: F64(), remaining: F64(), limit: F64(), resetAt: Type.String() });
export type NanoGptWeeklyInputTokens = Static<typeof NanoGptWeeklyInputTokens>;

export const NanoGptRouting = Type.Object({ recommendedMode: Type.Optional(Type.String()) });
export type NanoGptRouting = Static<typeof NanoGptRouting>;

export const NanoGptSubscriptionState = Type.Object({
  version: Ref(PayloadVersion1),
  fetched_at: Type.String(),
  active: Type.Boolean(),
  state: Ref(NanoGptAccountState),
  weeklyInputTokens: Type.Optional(Ref(NanoGptWeeklyInputTokens)),
  routing: Type.Optional(Ref(NanoGptRouting)),
});
export type NanoGptSubscriptionState = Static<typeof NanoGptSubscriptionState>;

export const PlanLimit = Type.Object({
  window: Ref(PlanWindow),
  percent_used: F64(),
  resets_at: Nullable(Type.String()),
  status: Ref(UsageBudgetLevel),
  warning_thresholds: Type.Array(F64()),
  crossed_warn_at: Type.Array(F64()),
  limit_at: F64(),
  action: Ref(UsageBudgetAction),
  over_limit: Type.Boolean(),
});
export type PlanLimit = Static<typeof PlanLimit>;

export const ClaudeAccountWindow = Type.Object({ window: Ref(PlanWindow), percent_used: F64(), resets_at: Nullable(Type.String()) });
export type ClaudeAccountWindow = Static<typeof ClaudeAccountWindow>;

export const ClaudeAccountState = Enum(["ok", "limited", "out", "unknown"]);
export type ClaudeAccountState = Static<typeof ClaudeAccountState>;

export const ClaudeAccountReport = Type.Object({
  name: Type.String(),
  in_use: Type.Boolean(),
  state: Ref(ClaudeAccountState),
  detail: Type.String(),
  email: Nullable(Type.String()),
  subscription_type: Nullable(Type.String()),
  windows: Type.Array(Ref(ClaudeAccountWindow)),
  login_command: Type.Optional(Type.String()),
});
export type ClaudeAccountReport = Static<typeof ClaudeAccountReport>;

export const ClaudePlanLimitsReport = Type.Object({
  updated_at: Type.String(),
  subscription_type: Nullable(Type.String()),
  windows: Type.Array(Ref(PlanLimit)),
  account: Type.Optional(Type.String()),
  accounts: Type.Array(Ref(ClaudeAccountReport), { default: [] }),
});
export type ClaudePlanLimitsReport = Static<typeof ClaudePlanLimitsReport>;

export const AgyPlanGroup = Type.Object({ name: Type.String(), windows: Type.Array(Ref(PlanLimit)) });
export type AgyPlanGroup = Static<typeof AgyPlanGroup>;

export const AgyPlanLimitsReport = Type.Object({ updated_at: Type.String(), account: Type.Optional(Type.String()), groups: Type.Array(Ref(AgyPlanGroup)) });
export type AgyPlanLimitsReport = Static<typeof AgyPlanLimitsReport>;

export const UsageSummaryReport = Type.Object({
  period: Type.String(),
  period_since: Type.Optional(Type.String()),
  timezone: Type.String(),
  summary: Type.Array(Ref(UsageSummaryRow)),
  cache_health: Type.Array(Ref(UsageCacheHealth)),
  anomaly_count_7d: Usize(),
  anomaly_counts_7d: Type.Array(Ref(UsageAnomalyCount)),
  cache_coverage: Type.Array(Ref(UsageCacheCoverage)),
  cost_sources: Type.Array(Ref(UsageCostSource)),
  rate_limits: Type.Array(Ref(UsageRateLimitReading)),
  nanogpt_subscription: Nullable(Ref(NanoGptSubscriptionState)),
  claude_plan_limits: Nullable(Ref(ClaudePlanLimitsReport)),
  agy_plan_limits: Nullable(Ref(AgyPlanLimitsReport)),
  call_attempts: Ref(UsageCallAttempts),
  budgets: Type.Array(Ref(UsageBudget)),
});
export type UsageSummaryReport = Static<typeof UsageSummaryReport>;

export const UsageGroupedReport = Type.Object({
  dimension: Ref(UsageDimension),
  period: Type.String(),
  period_since: Type.Optional(Type.String()),
  summary: Type.Array(Ref(GroupedUsageRow)),
});
export type UsageGroupedReport = Static<typeof UsageGroupedReport>;

export const UsageBudgetReport = Type.Object({
  timezone: Type.String(),
  budgets: Type.Array(Ref(UsageBudget)),
  call_attempts: Ref(UsageCallAttempts),
  claude_plan_limits: Type.Optional(Ref(ClaudePlanLimitsReport)),
  agy_plan_limits: Type.Optional(Ref(AgyPlanLimitsReport)),
});
export type UsageBudgetReport = Static<typeof UsageBudgetReport>;

export const UsageAnomaliesReport = Type.Object({ anomalies: Type.Array(Ref(UsageAnomaly)) });
export type UsageAnomaliesReport = Static<typeof UsageAnomaliesReport>;

export const UsageExportReport = Type.Object({ data: Type.String() });
export type UsageExportReport = Static<typeof UsageExportReport>;

export const UsageResult = OneOf([
  Tagged("mode", "summary", UsageSummaryReport),
  Tagged("mode", "summary_by", UsageGroupedReport),
  Tagged("mode", "budget", UsageBudgetReport),
  Tagged("mode", "anomalies", UsageAnomaliesReport),
  Tagged("mode", "csv", UsageExportReport),
  Tagged("mode", "tsv", UsageExportReport),
]);
export type UsageResult = Static<typeof UsageResult>;
