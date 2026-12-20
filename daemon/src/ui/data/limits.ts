import {
  agyPlanLimits,
  claudePlanLimits,
  focusedBudget,
  levelWarning,
  PLAN_WINDOWS,
  showPlanLimit,
  showUsage,
} from "../../browser/budget_display.ts"
import { budgetFocus, type BudgetScope } from "../../browser/preferences.ts"
import { useLive } from "./live"
import { useOperation } from "./operations"
import { setPreference, usePreferences } from "./preferences"

export interface Limit {
  name: string
  short: string
  percent: number
  near: boolean
}

const percentOf = (used: number) => Math.round(used * 100)

const AUTO = "auto"

interface Shown {
  name: string | null
  scope: BudgetScope
}

function shownBudget(wanted: string): Shown {
  try {
    return budgetFocus(wanted)
  } catch {
    return { name: null, scope: AUTO }
  }
}

const asWanted = ({ name, scope }: Shown) => (name === null ? scope : scope === AUTO ? name : `${name}:${scope}`)

export function useShownBudget() {
  const shown = shownBudget(usePreferences((preferences) => preferences.budget))
  return {
    ...shown,
    change: (next: Partial<Shown>) => setPreference("budget", asWanted({ ...shown, ...next })),
  }
}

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

  const focused = focusedBudget(data.budgets, asWanted(shownBudget(wanted)))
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
