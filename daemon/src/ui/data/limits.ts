import {
  agyPlanLimits,
  claudePlanLimits,
  focusedBudget,
  levelWarning,
  PLAN_WINDOWS,
  showPlanLimit,
  showUsage,
} from "../../browser/budget_display.ts"
import { useLive } from "./live"
import { useOperation } from "./operations"
import { usePreferences } from "./preferences"

export interface Limit {
  name: string
  short: string
  percent: number
  near: boolean
}

const percentOf = (used: number) => Math.round(used * 100)

export function useLimits(): Limit[] {
  const { showUsage: mode, budget: wanted } = usePreferences()
  const spent = useLive((live) => live.spendingRequestsFinished)
  const { data } = useOperation("usage", { budget: true }, { enabled: mode !== "off", after: [spent] })
  if (mode === "off" || data?.mode !== "budget") return []

  const { claude_plan_limits: claude, agy_plan_limits: agy } = data
  if (claude !== undefined || agy !== undefined) {
    const limits = claude === undefined ? agy && agyPlanLimits(agy) : claudePlanLimits(claude)
    return (limits ?? [])
      .filter(({ limit }) => showPlanLimit(mode, limit))
      .map(({ name, limit }) => ({
        name,
        short: PLAN_WINDOWS[limit.window].short,
        percent: percentOf(limit.percent_used),
        near: levelWarning(limit),
      }))
  }

  const focused = focusedBudget(data.budgets, wanted)
  if (focused === undefined || !showUsage(mode, focused.budget)) return []
  const { name } = focused.budget
  const pace = focused.scope === "pace" ? ", for this point in the period" : ""
  return [
    {
      name: name + pace,
      short: name,
      percent: percentOf(focused.level.percent_used),
      near: levelWarning(focused.level),
    },
  ]
}
