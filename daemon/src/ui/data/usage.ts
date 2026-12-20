import { agyPlanLimits, claudePlanLimits, levelWarning } from "../../browser/budget_display.ts"
import { useLive } from "./live"
import { useOperation } from "./operations"
import { providerName } from "./providers"
import { run } from "./shore"
import { compact, dollars } from "./spending"
import type { UsageArgs, UsageBudgetAction, UsageDimension, UsageResult, UsageTotals } from "./types"
import { many } from "./words"

export type Period = "today" | "week" | "month" | "7d" | "30d" | "all"

export const periods: { value: Period; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
]

export const dimensions: { value: UsageDimension; label: string }[] = [
  { value: "model", label: "By model" },
  { value: "provider", label: "By provider" },
  { value: "api_key", label: "By key" },
  { value: "call_type", label: "By what it was for" },
  { value: "kind", label: "By use of tools" },
  { value: "cost_source", label: "By where the price is from" },
]

const purposes: Record<string, { one: string; all: string }> = {
  message: { one: "Reply", all: "Replies" },
  message_no_tools: { one: "Reply without tools", all: "Replies without tools" },
  message_with_tools: { one: "Reply with tools", all: "Replies with tools" },
  tool_loop: { one: "Reply, after a tool", all: "Replies, after a tool" },
  wake: { one: "Wake", all: "Wakes" },
  wake_tool_loop: { one: "Wake, after a tool", all: "Wakes, after a tool" },
  compaction: { one: "Summing up", all: "Summing up" },
  label: { one: "Naming an earlier part", all: "Naming earlier parts" },
  subagent: { one: "Subagent", all: "Subagents" },
  keepalive: { one: "Keeping the cache warm", all: "Keeping the cache warm" },
  memory_query: { one: "Searching memory", all: "Searching memory" },
  dreaming: { one: "Dreaming", all: "Dreaming" },
  dreaming_tool_loop: { one: "Dreaming, after a tool", all: "Dreaming, after a tool" },
}

const priceSources: Record<string, string> = {
  provider_reported: "Told by the provider",
  subscription: "Paid by subscription",
  pricing_catalog: "From the price list",
  unknown: "No known price",
}

export const purposeName = (purpose: string) => purposes[purpose]?.all ?? purpose

export const callName = (purpose: string | null) => (purpose === null ? "Call" : (purposes[purpose]?.one ?? purpose))

export type Only = Pick<UsageArgs, "provider" | "model" | "api_key" | "call_type">

interface Group {
  name: string
  only?: Only
}

function pairOf(group: string): [string, string] {
  const at = group.indexOf(" ")
  return [group.slice(0, at), group.slice(at + 1)]
}

export function groupOf(by: UsageDimension, group: string): Group {
  switch (by) {
    case "model": {
      const [provider, model] = pairOf(group)
      return { name: model, only: { provider, model } }
    }
    case "api_key": {
      const [provider, key] = pairOf(group)
      const name = key === "unknown" ? "key not recorded" : key
      return { name: `${providerName(provider)}, ${name}`, only: { provider, api_key: key } }
    }
    case "provider":
      return { name: providerName(group), only: { provider: group } }
    case "call_type":
      return { name: purposeName(group), only: { call_type: group } }
    case "kind":
      return { name: purposeName(group) }
    case "cost_source":
      return { name: priceSources[group] ?? group }
  }
}

export const within = (by: UsageDimension): UsageDimension =>
  by === "provider" || by === "api_key" ? "model" : "call_type"

export const tokensOf = (totals: UsageTotals) =>
  totals.total_input + totals.total_output + totals.total_cache_read + totals.total_cache_write

export const callsAndTokens = (totals: UsageTotals) =>
  [
    many(totals.call_count, "call"),
    `${compact(totals.total_input)} tokens in`,
    `${compact(totals.total_output)} out`,
    totals.total_cache_read === 0 ? "" : `${compact(totals.total_cache_read)} from the cache`,
    totals.total_cache_write === 0 ? "" : `${compact(totals.total_cache_write)} into the cache`,
  ]
    .filter(Boolean)
    .join(" · ")

const nothing: UsageTotals = {
  call_count: 0,
  total_input: 0,
  total_output: 0,
  total_cache_read: 0,
  total_cache_write: 0,
  total_cost: 0,
}

export const sumOf = (rows: UsageTotals[]) =>
  rows.reduce(
    (sum, row) => ({
      call_count: sum.call_count + row.call_count,
      total_input: sum.total_input + row.total_input,
      total_output: sum.total_output + row.total_output,
      total_cache_read: sum.total_cache_read + row.total_cache_read,
      total_cache_write: sum.total_cache_write + row.total_cache_write,
      total_cost: sum.total_cost + row.total_cost,
    }),
    nothing,
  )

const useUsage = (args: UsageArgs, enabled = true) => {
  const spent = useLive((live) => live.spendingRequestsFinished)
  return useOperation("usage", args, { enabled, after: [spent], saysItself: true })
}

export type UsageSummary = Extract<UsageResult, { mode: "summary" }>

export function useUsageSummary() {
  const { data, error } = useUsage({ last: "month" })
  return { summary: data?.mode === "summary" ? data : undefined, error }
}

export function useSpending(by: UsageDimension, args: UsageArgs) {
  const { data, error, isFetching } = useUsage({ ...args, group_by: by })
  return { spending: data?.mode === "summary_by" ? data : undefined, error, isFetching }
}

export function useUnusualCalls(enabled: boolean) {
  const { data, error } = useUsage({ last: "7d", anomalies: true }, enabled)
  return { calls: data?.mode === "anomalies" ? data.anomalies : undefined, error }
}

export async function downloadUsage(format: "csv" | "tsv", args: UsageArgs) {
  const result = await run("usage", { ...args, ...(format === "csv" ? { export_csv: true } : { export_tsv: true }) })
  if (result.mode !== "csv" && result.mode !== "tsv") throw new Error("Shore didn’t send a file.")
  return result.data
}

export interface UsedLimit {
  name: string
  used: number
  amount?: string
  resets: string | null
  near: boolean
  over?: string
}

const consequences: Record<UsageBudgetAction, string> = {
  warn: "It only warns.",
  block: "Nothing more is sent until then.",
  pause_background: "Background work waits until then.",
  pause_wakes: "Wakes wait until then.",
}

const during = { hour: "this hour", day: "today", week: "this week", month: "this month" }

const percent = (part: number) => `${Math.round(part * 100)}%`

export function limitsOf({ claude_plan_limits, agy_plan_limits, nanogpt_subscription, budgets }: UsageSummary) {
  const plans = [
    ...(claude_plan_limits === null ? [] : claudePlanLimits(claude_plan_limits)),
    ...(agy_plan_limits === null ? [] : agyPlanLimits(agy_plan_limits)),
  ].map(({ name, limit }): UsedLimit => ({
    name,
    used: limit.percent_used,
    resets: limit.resets_at,
    near: levelWarning(limit),
    ...(limit.over_limit ? { over: `Past ${percent(limit.limit_at)}. ${consequences[limit.action]}` } : {}),
  }))
  const tokens = nanogpt_subscription?.weeklyInputTokens
  const nanogpt: UsedLimit[] =
    tokens === undefined
      ? []
      : [
          {
            name: "NanoGPT weekly limit",
            used: tokens.used / tokens.limit,
            amount: `${compact(tokens.used)} of ${compact(tokens.limit)} tokens`,
            resets: tokens.resetAt,
            near: tokens.remaining <= 0,
          },
        ]
  const spending = budgets.flatMap((budget): UsedLimit[] => {
    const over = (passed: boolean, action: UsageBudgetAction) =>
      passed ? { over: `Over its limit. ${consequences[action]}` } : {}
    const { pace } = budget
    return [
      {
        name: budget.name,
        used: budget.percent_used,
        amount: `${dollars(budget.current_cost)} of ${dollars(budget.cost_limit)}`,
        resets: budget.reset_at,
        near: levelWarning(budget),
        ...over(budget.over_limit, budget.effective_action),
      },
      ...(pace === undefined
        ? []
        : [
            {
              name: `${budget.name}, ${during[pace.period]}`,
              used: pace.percent_used,
              amount: `${dollars(pace.current_cost)} of ${dollars(pace.allowance)}`,
              resets: pace.window_end,
              near: levelWarning(pace),
              ...over(pace.over_limit, pace.effective_action),
            },
          ]),
    ]
  })
  return [...plans, ...nanogpt, ...spending]
}

const anomalies: Record<string, string> = {
  unexpected_write: "wrote the prompt cache again instead of reading it",
  keepalive_miss: "came too late to keep the cache warm",
  cold_keepalive: "tried to keep a cache warm that was already cold",
  keepalive_rewrote: "wrote most of the cache again while keeping it warm",
  keepalive_double_miss: "missed the cache twice while keeping it warm",
}

export const anomalyWords = (anomaly: string | null) => (anomaly === null ? "" : (anomalies[anomaly] ?? anomaly))

export function unusualOf({ anomaly_counts_7d, call_attempts, cost_sources, cache_health }: UsageSummary) {
  const open = call_attempts.pending + call_attempts.unresolved
  const unpriced = cost_sources.reduce((sum, source) => sum + source.unpriced_calls, 0)
  return [
    ...anomaly_counts_7d.map(({ anomaly, calls }) => `${many(calls, "call")} in 7 days ${anomalyWords(anomaly)}.`),
    ...(open === 0
      ? []
      : [
          `${many(open, "call")} never finished, so up to ${dollars(call_attempts.estimated_cost_at_risk)} may be missing.`,
        ]),
    ...(unpriced === 0 ? [] : [`There’s no known price for ${many(unpriced, "call")} this month, counted as $0.`]),
    ...cache_health
      .filter(({ state, streak }) => state === "cold" && streak > 1)
      .map(({ character, streak }) => `${character}’s last ${many(streak, "call")} didn’t find the prompt cache.`),
  ]
}
