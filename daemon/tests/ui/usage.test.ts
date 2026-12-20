import { describe, expect, test } from "bun:test"
import type { UsageDimension, UsageTotals } from "../../src/ui/data/types.ts"
import { budget, claudeLimits, DAY, googleLimits, limit, pace, usageSummary } from "./made-up-usage.ts"
import { HOLD, refusal, useShore } from "./shore.ts"

const page = useShore()

const usage = () => import("../../src/ui/data/usage.ts")

const totals = (more: Partial<UsageTotals> = {}): UsageTotals => ({
  call_count: 1,
  total_input: 2000,
  total_output: 300,
  total_cache_read: 0,
  total_cache_write: 0,
  total_cost: 0.5,
  ...more,
})

const anomaly = {
  ts: "",
  character: "ada",
  model: "opus",
  call_type: "message",
  anomaly: null,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
}

describe("usage", () => {
  test("names what a call was for", async () => {
    const { callName, purposeName } = await usage()
    expect([purposeName("message"), purposeName("new_thing")]).toEqual(["Replies", "new_thing"])
    expect([callName("message"), callName("new_thing"), callName(null)]).toEqual(["Reply", "new_thing", "Call"])
  })

  test("names each group, and knows how to look into it", async () => {
    const { groupOf, within } = await usage()
    const cases: [UsageDimension, string][] = [
      ["model", "openrouter vendor/a model"],
      ["api_key", "openai Work key"],
      ["api_key", "openai unknown"],
      ["provider", "zai"],
      ["call_type", "wake"],
      ["kind", "message_with_tools"],
      ["cost_source", "subscription"],
      ["cost_source", "new_source"],
    ]
    expect(cases.map(([by, group]) => groupOf(by, group))).toEqual([
      { name: "vendor/a model", only: { provider: "openrouter", model: "vendor/a model" } },
      { name: "OpenAI, Work key", only: { provider: "openai", api_key: "Work key" } },
      { name: "OpenAI, key not recorded", only: { provider: "openai", api_key: "unknown" } },
      { name: "Z.ai", only: { provider: "zai" } },
      { name: "Wakes", only: { call_type: "wake" } },
      { name: "Replies with tools" },
      { name: "Paid by subscription" },
      { name: "new_source" },
    ])
    expect((["provider", "api_key", "model", "call_type"] as const).map(within)).toEqual([
      "model",
      "model",
      "call_type",
      "call_type",
    ])
  })

  test("adds up calls and tokens", async () => {
    const { callsAndTokens, sumOf, tokensOf } = await usage()
    expect(callsAndTokens(totals())).toBe("1 call · 2K tokens in · 300 out")
    const cached = totals({ call_count: 2, total_cache_read: 5, total_cache_write: 7 })
    expect(callsAndTokens(cached)).toBe("2 calls · 2K tokens in · 300 out · 5 from the cache · 7 into the cache")
    expect(tokensOf(cached)).toBe(2312)
    expect(sumOf([totals(), cached])).toEqual({
      call_count: 3,
      total_input: 4000,
      total_output: 600,
      total_cache_read: 5,
      total_cache_write: 7,
      total_cost: 1,
    })
    expect(Object.values(sumOf([]))).toEqual([0, 0, 0, 0, 0, 0])
  })

  test("is read for the month, by kind, or for unusual calls, and its page says what goes wrong", async () => {
    const { useSpending, useUnusualCalls, useUsageSummary } = await usage()
    const grouped = {
      mode: "summary_by",
      dimension: "model",
      period: "month",
      summary: [{ group: "a b", ...totals() }],
    }
    page.answer({
      usage: ({ group_by, anomalies }: { group_by?: string; anomalies?: boolean }) =>
        group_by !== undefined
          ? grouped
          : anomalies === true
            ? { mode: "anomalies", anomalies: [anomaly] }
            : usageSummary(),
    })
    const { result } = await page.hook(() => ({
      month: useUsageSummary().summary,
      by: useSpending("model", { last: "month" }).spending,
      odd: useUnusualCalls(true).calls,
    }))
    expect(result.current).toEqual({ month: usageSummary(), by: grouped, odd: [anomaly] } as never)
    expect(page.asked("usage")).toEqual([
      { last: "month" },
      { last: "month", group_by: "model" },
      { last: "7d", anomalies: true },
    ])

    page.answer({ usage: () => HOLD })
    await page.acting(() => {
      void page.shore.requests.submit("message", { text: "Hello" }, { rid: "r1" })
      page.socket.receive({ type: "request_finished", rid: "r1", outcome: "completed" })
    })
    expect(page.asked("usage").length).toBe(6)

    page.client.clear()
    page.answer({
      usage: () => {
        throw new Error("No answer.")
      },
    })
    const failed = await page.hook(() => [useUsageSummary(), useSpending("model", {}), useUnusualCalls(true)])
    expect(failed.result.current.map(({ error }) => error?.message)).toEqual(["No answer.", "No answer.", "No answer."])
    expect(page.error()).toBe("")
  })

  test("only takes the answer it asked for", async () => {
    const { useSpending, useUnusualCalls, useUsageSummary } = await usage()
    page.answer({ usage: { mode: "csv", data: "" } })
    const { result } = await page.hook(() => [
      useUsageSummary().summary,
      useSpending("model", {}).spending,
      useUnusualCalls(true).calls,
    ])
    expect(result.current).toEqual([undefined, undefined, undefined])
  })

  test("looks for unusual calls only when they're shown", async () => {
    const { useUnusualCalls } = await usage()
    await page.hook(useUnusualCalls, false)
    expect(page.asked("usage")).toEqual([])
  })

  test("can be downloaded", async () => {
    const { downloadUsage } = await usage()
    page.answer({
      usage: ({ export_csv }: { export_csv?: boolean }) =>
        export_csv === true ? { mode: "csv", data: "a,b" } : { mode: "tsv", data: "a\tb" },
    })
    expect([await downloadUsage("csv", { last: "month" }), await downloadUsage("tsv", {})]).toEqual(["a,b", "a\tb"])
    expect(page.asked("usage")).toEqual([{ last: "month", export_csv: true }, { export_tsv: true }])
    page.answer({ usage: { mode: "anomalies", anomalies: [] } })
    expect(await refusal(downloadUsage("csv", {}))).toBe("Shore didn’t send a file.")
  })
})

describe("limits", () => {
  test("are those of subscriptions, NanoGPT and budgets, in that order", async () => {
    const { limitsOf } = await usage()
    expect(limitsOf(usageSummary())).toEqual([])
    const weekly = { used: 5e6, remaining: 0, limit: 1e7, resetAt: "Monday" }
    const nanogpt = { version: 1 as const, fetched_at: "", active: true, state: "active" as const }
    const past = limit("seven_day", 0.95, { over_limit: true, action: "pause_wakes" })
    expect(
      limitsOf(
        usageSummary({
          claude_plan_limits: claudeLimits(limit("five_hour", 0.42), past),
          agy_plan_limits: googleLimits("Gemini", limit("five_hour", 0.1)),
          nanogpt_subscription: { ...nanogpt, weeklyInputTokens: weekly },
          budgets: [
            budget("Daily", 1.2, {
              over_limit: true,
              effective_action: "block",
              pace: pace(0.4, { period: "week", crossed_warn_at: [0.3] }),
            }),
            budget("Monthly", 0.2, { pace: pace(2, { over_limit: true, effective_action: "pause_background" }) }),
          ],
        }),
      ),
    ).toEqual([
      { name: "Claude 5-hour limit", used: 0.42, resets: DAY, near: false },
      {
        name: "Claude weekly limit",
        used: 0.95,
        resets: DAY,
        near: true,
        over: "Past 90%. Wakes wait until then.",
      },
      { name: "agy Gemini 5-hour limit", used: 0.1, resets: DAY, near: false },
      { name: "NanoGPT weekly limit", used: 0.5, amount: "5M of 10M tokens", resets: "Monday", near: true },
      {
        name: "Daily",
        used: 1.2,
        amount: "$1.00 of $2.00",
        resets: DAY,
        near: true,
        over: "Over its limit. Nothing more is sent until then.",
      },
      { name: "Daily, this week", used: 0.4, amount: "$1.00 of $1.00", resets: DAY, near: true },
      { name: "Monthly", used: 0.2, amount: "$1.00 of $2.00", resets: DAY, near: false },
      {
        name: "Monthly, today",
        used: 2,
        amount: "$1.00 of $1.00",
        resets: DAY,
        near: true,
        over: "Over its limit. Background work waits until then.",
      },
    ])
    const left = { ...weekly, remaining: 1 }
    const [tokens] = limitsOf(usageSummary({ nanogpt_subscription: { ...nanogpt, weeklyInputTokens: left } }))
    expect(tokens?.near).toBe(false)
    expect(limitsOf(usageSummary({ nanogpt_subscription: nanogpt }))).toEqual([])
  })
})

describe("what's unusual", () => {
  test("is told in words", async () => {
    const { anomalyWords, unusualOf } = await usage()
    expect([anomalyWords(null), anomalyWords("new_thing")]).toEqual(["", "new_thing"])
    const source = { cost_source: "unknown", calls: 3, total_cost: 0 }
    const health = (character: string, state: "cold" | "warm", streak: number) => ({ character, state, streak })
    const calm = {
      cost_sources: [{ ...source, unpriced_calls: 0 }],
      cache_health: [health("ada", "cold", 1), health("bo", "warm", 5)],
    }
    expect(unusualOf(usageSummary(calm))).toEqual([])
    expect(
      unusualOf(
        usageSummary({
          anomaly_counts_7d: [{ anomaly: "unexpected_write", calls: 1, cache_write_tokens: 0 }],
          call_attempts: { pending: 1, unresolved: 2, estimated_cost_at_risk: 0.25 },
          cost_sources: [
            { ...source, unpriced_calls: 1 },
            { ...source, unpriced_calls: 2 },
          ],
          cache_health: [health("ada", "cold", 2), ...calm.cache_health],
        }),
      ),
    ).toEqual([
      "1 call in 7 days wrote the prompt cache again instead of reading it.",
      "3 calls never finished, so up to $0.25 may be missing.",
      "There’s no known price for 3 calls this month, counted as $0.",
      "ada’s last 2 calls didn’t find the prompt cache.",
    ])
  })
})
