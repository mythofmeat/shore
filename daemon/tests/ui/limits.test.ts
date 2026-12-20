import { describe, expect, test } from "bun:test"
import { useShore } from "./shore.ts"

const page = useShore()

const DAY = "2026-12-10T00:00:00Z"

const level = {
  status: "ok",
  action: "warn",
  effective_action: "warn",
  warning_thresholds: [],
  crossed_warn_at: [],
  over_limit: false,
}

const pace = (percent_used: number, more = {}) => ({
  ...level,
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

const budget = (name: string, percent_used: number, more = {}) => ({
  ...level,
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

const limit = (window: string, percent_used: number, more = {}) => ({
  ...level,
  window,
  percent_used,
  resets_at: DAY,
  limit_at: 0.9,
  ...more,
})

const report = (budgets: object[], more = {}) => ({
  mode: "budget",
  timezone: "UTC",
  budgets,
  call_attempts: { pending: 0, unresolved: 0, estimated_cost_at_risk: 0 },
  ...more,
})

const claude = (...windows: object[]) => ({
  claude_plan_limits: { updated_at: DAY, subscription_type: "max", windows, accounts: [] },
})

const shown = async (showUsage: "off" | "always" | "warn", wanted = "auto") => {
  const { useLimits } = await import("../../src/ui/data/limits.ts")
  const { setPreference } = await import("../../src/ui/data/preferences.ts")
  await page.acting(() => {
    setPreference("showUsage", showUsage)
    setPreference("budget", wanted)
  })
  const { result } = await page.hook(useLimits)
  return result
}

describe("limits", () => {
  test("nothing is asked or shown when they're off", async () => {
    page.answer({ usage: report([budget("Monthly", 0.5)]) })
    expect((await shown("off")).current).toEqual([])
    expect(page.asked("usage")).toEqual([])
  })

  test("the fullest budget is shown, and kept up to date as money is spent", async () => {
    page.answer({ usage: report([budget("Monthly", 0.246), budget("Daily", 0.5)]) })
    const limits = await shown("always")
    expect(limits.current).toEqual([{ name: "Daily", short: "Daily", percent: 50, near: false }])
    expect(page.asked("usage")).toEqual([{ budget: true }])

    page.answer({ usage: report([budget("Daily", 0.9, { crossed_warn_at: [0.8] })]) })
    await page.acting(() => {
      void page.shore.requests.submit("message", { text: "Hello" }, { rid: "r1" })
      page.socket.receive({ type: "request_finished", rid: "r1", outcome: "completed" })
    })
    expect(limits.current).toEqual([{ name: "Daily", short: "Daily", percent: 90, near: true }])
  })

  test("a budget can be chosen, by itself or for this point in the period", async () => {
    page.answer({ usage: report([budget("Monthly", 0.246, { pace: pace(0.4) }), budget("Daily", 0.5)]) })
    expect((await shown("always", "Monthly:cap")).current).toEqual([
      { name: "Monthly", short: "Monthly", percent: 25, near: false },
    ])
    expect((await shown("always", "Monthly")).current).toEqual([
      { name: "Monthly, for this point in the period", short: "Monthly", percent: 40, near: false },
    ])
    expect((await shown("always", "Gone")).current).toEqual([])
  })

  test("a choice that makes no sense counts as none", async () => {
    page.answer({ usage: report([budget("Daily", 0.5)]) })
    expect((await shown("always", "a:b:c")).current).toMatchObject([{ name: "Daily" }])
  })

  test("it can be only when one is near", async () => {
    page.answer({ usage: report([budget("Daily", 0.5)]) })
    expect((await shown("warn")).current).toEqual([])
    page.answer({ usage: report([budget("Daily", 1.2, { over_limit: true })]) })
    page.client.clear()
    expect((await shown("warn")).current).toMatchObject([{ percent: 120, near: true }])
  })

  test("a plan's own limits take the place of budgets", async () => {
    const near = limit("seven_day", 0.85, { crossed_warn_at: [0.8] })
    page.answer({ usage: report([budget("Daily", 0.5)], claude(limit("five_hour", 0.42), near)) })
    expect((await shown("always")).current).toEqual([
      { name: "Claude 5-hour limit", short: "5h", percent: 42, near: false },
      { name: "Claude weekly limit", short: "7d", percent: 85, near: true },
    ])
    expect((await shown("warn")).current).toMatchObject([{ short: "7d" }])

    const groups = [{ name: "Gemini", windows: [limit("five_hour", 0.1)] }]
    page.answer({ usage: report([], { agy_plan_limits: { updated_at: DAY, groups } }) })
    page.client.clear()
    expect((await shown("always")).current).toEqual([
      { name: "agy Gemini 5-hour limit", short: "5h", percent: 10, near: false },
    ])
  })
})

describe("the budget to show", () => {
  const choice = async (wanted: string) => {
    const { useShownBudget } = await import("../../src/ui/data/limits.ts")
    const { setPreference, usePreferences } = await import("../../src/ui/data/preferences.ts")
    await page.acting(() => setPreference("budget", wanted))
    const { result } = await page.hook(useShownBudget)
    return {
      now: () => [result.current.name, result.current.scope],
      change: async (next: Parameters<typeof result.current.change>[0]) => {
        await page.acting(() => result.current.change(next))
        return usePreferences.getState().budget
      },
    }
  }

  test("is kept the way v3 keeps it", async () => {
    const { change, now } = await choice("auto")
    expect(now()).toEqual([null, "auto"])
    expect(await change({ name: "Daily" })).toBe("Daily")
    expect(await change({ scope: "pace" })).toBe("Daily:pace")
    expect(now()).toEqual(["Daily", "pace"])
    expect(await change({ name: null })).toBe("pace")
    expect(now()).toEqual([null, "pace"])
    expect(await change({ scope: "auto" })).toBe("auto")
  })
})
