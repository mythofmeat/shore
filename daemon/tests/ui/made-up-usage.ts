import type { PlanLimit, UsageBudget, UsagePace } from "../../src/protocol/operations.ts"
import type { UsageSummary } from "../../src/ui/data/usage.ts"

export const DAY = "2026-12-10T00:00:00Z"

const level = {
  status: "ok" as const,
  action: "warn" as const,
  warning_thresholds: [],
  crossed_warn_at: [],
  over_limit: false,
}

export const pace = (percent_used: number, more: Partial<UsagePace> = {}): UsagePace => ({
  ...level,
  effective_action: "warn",
  period: "day",
  window_start: DAY,
  window_end: DAY,
  allowance: 1,
  base_allowance: 1,
  rollover: 0,
  debt_adjustment: 0,
  current_cost: 1,
  remaining: 1,
  percent_used,
  periods_remaining: 1,
  ...more,
})

export const budget = (name: string, percent_used: number, more: Partial<UsageBudget> = {}): UsageBudget => ({
  ...level,
  effective_action: "warn",
  name,
  period: "day",
  period_start: DAY,
  period_end: DAY,
  reset_at: DAY,
  timezone: "UTC",
  current_cost: 1,
  cost_limit: 2,
  percent_used,
  compaction_allowed_over_budget: true,
  filters: { character: null, provider: null, api_key: null, model: null, call_type: null, usage_kind: [] },
  ...more,
})

export const limit = (window: PlanLimit["window"], percent_used: number, more: Partial<PlanLimit> = {}): PlanLimit => ({
  ...level,
  window,
  percent_used,
  resets_at: DAY,
  limit_at: 0.9,
  ...more,
})

export const claudeLimits = (...windows: PlanLimit[]) => ({
  updated_at: DAY,
  subscription_type: "max",
  windows,
  accounts: [],
})

export const googleLimits = (name: string, ...windows: PlanLimit[]) => ({
  updated_at: DAY,
  groups: [{ name, windows }],
})

export const usageSummary = (more: Partial<UsageSummary> = {}): UsageSummary => ({
  mode: "summary",
  period: "month",
  timezone: "UTC",
  summary: [],
  cache_health: [],
  anomaly_count_7d: 0,
  anomaly_counts_7d: [],
  cache_coverage: [],
  cost_sources: [],
  rate_limits: [],
  nanogpt_subscription: null,
  claude_plan_limits: null,
  agy_plan_limits: null,
  call_attempts: { pending: 0, unresolved: 0, estimated_cost_at_risk: 0 },
  budgets: [],
  ...more,
})
