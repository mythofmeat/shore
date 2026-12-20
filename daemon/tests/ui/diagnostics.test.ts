import { beforeEach, describe, expect, spyOn, test } from "bun:test"
import type { CallSummary, ErrorLogResult, StatusReport, WebRequestInfo } from "../../src/ui/data/types.ts"
import { reminder, thread } from "./made-up.ts"
import { usageSummary } from "./made-up-usage.ts"
import { daemonRequests, useShore } from "./shore.ts"

const page = useShore()

const diagnostics = () => import("../../src/ui/data/diagnostics.ts")

const status = (more: Partial<StatusReport> = {}): StatusReport => ({
  character: "ada",
  keepalive_halts: [],
  turn_count: 1,
  active_model: null,
  config_dir: "",
  data_dir: "",
  cache_dir: "",
  pending_deferred_edit_count: 0,
  pending_deferred_edits: [],
  tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
  activity: null,
  history_index: null,
  sections: [],
  reminders: [reminder(1)],
  ...more,
})

const server = (name: string, state: "connected" | "unavailable" | "retrying" | "invalid", more = {}) => ({
  name,
  transport: null,
  state,
  connected_tools: 1,
  last_error: null,
  next_retry_at: null,
  ...more,
})

const mcp = (...servers: ReturnType<typeof server>[]) => ({ configured: 0, connected: 0, unavailable: 0, servers })

const errors = (more: Partial<ErrorLogResult> = {}): ErrorLogResult => ({
  errors: { count: 0, recent: [] },
  key_fallbacks: { count: 0, recent: [] },
  ...more,
})

const call = (more: Partial<CallSummary> = {}): CallSummary => ({
  id: 1,
  call_id: "c1",
  ts: "",
  call_type: "message",
  character: "ada",
  model: "opus",
  provider: "anthropic",
  finish_reason: "stop",
  usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
  duration_ms: 1234,
  error: null,
  request_bytes: 0,
  response_bytes: 0,
  ...more,
})

const sent = (rid: string, more: Partial<WebRequestInfo> = {}): WebRequestInfo => ({
  id: rid,
  rid,
  operation: "message",
  label: "Send a message",
  character: "ada",
  thread: "story",
  started_at: 0,
  expires_at: 0,
  phase: "completed",
  result_omitted: false,
  ...more,
})

beforeEach(() => {
  daemonRequests.length = 0
})

describe("how Shore is doing", () => {
  test("is read every ten seconds while a character is open, and the page says what goes wrong", async () => {
    const { useCalls, useErrors, useStatus } = await diagnostics()
    const log = { enabled: true, entries: [call()] }
    page.answer({ status: status(), call_log: log, error_log: errors() })
    const { result } = await page.hook(() => ({ status: useStatus().data, calls: useCalls().log, errors: useErrors() }))
    expect(result.current).toEqual({ status: status(), calls: log, errors: errors() })
    expect([page.asked("call_log"), page.asked("error_log")]).toEqual([[{ count: 10 }], [{ count: 5 }]])
    expect(page.asking(["status", {}, "ada", "story"])).toMatchObject({ refetchInterval: 10_000 })

    page.answer(() => {
      throw new Error("No answer.")
    })
    await page.acting(() => page.client.refetchQueries())
    expect(page.error()).toBe("")
  })

  test("isn't asked while no character is open", async () => {
    const { useStatus } = await diagnostics()
    await page.open({ selected_character: null, selected_thread: null })
    await page.hook(useStatus)
    expect(page.asked("status")).toEqual([])
  })

  test("names threads by their title, whoever they belong to", async () => {
    const { useThreadTitles } = await diagnostics()
    page.answer({
      list_characters: { characters: [{ name: "ada" }, { name: "bo" }] },
      list_threads: { character: "ada", threads: [thread("story", { label: "A story" })], current: "story" },
      all_threads: { characters: [{ character: "bo", threads: [thread("garden", { label: "Beans" })] }] },
    })
    await page.acting(() => page.shore.workspace.refreshNavigation())
    const { result } = await page.hook(useThreadTitles)
    expect([
      result.current("ada", "story"),
      result.current("bo", "garden"),
      result.current("bo", "story"),
      result.current("cy", "story"),
    ]).toEqual(["A story", "Beans", undefined, undefined])
  })

  test("says what each character is doing", async () => {
    const { workWords } = await diagnostics()
    const work = { character: "ada", thread: null, started_at: "", running_secs: 0 }
    expect((["message", "wake", "compaction"] as const).map((kind) => workWords({ ...work, kind }))).toEqual([
      "ada is replying",
      "ada is awake",
      "ada is summing up",
    ])
  })
})

describe("calls", () => {
  test("say how long they took", async () => {
    const { durationText } = await diagnostics()
    expect([0.4, 999, 1000, 1250, 59_949, 59_950, 60_000, 119_499, 119_500, 3_661_000].map(durationText)).toEqual([
      "0 ms",
      "999 ms",
      "1.0 s",
      "1.3 s",
      "59.9 s",
      "1 min 0 s",
      "1 min 0 s",
      "1 min 59 s",
      "2 min 0 s",
      "61 min 1 s",
    ])
  })

  test("say which model answered, and when it was cut short", async () => {
    const { callFacts } = await diagnostics()
    expect([
      callFacts(call()),
      callFacts(call({ model: null, duration_ms: null, finish_reason: null })),
      callFacts(call({ duration_ms: null, finish_reason: "max_tokens" })),
      callFacts(call({ model: null, finish_reason: "length" })),
    ]).toEqual([
      "opus · 1.2 s",
      "",
      "opus · stopped at the longest reply allowed",
      "1.2 s · stopped at the longest reply allowed",
    ])
  })
})

describe("troubles", () => {
  const when = (at: string) => `at ${at}`
  const texts = async (given?: StatusReport, logged?: ErrorLogResult) => {
    const { troublesOf } = await diagnostics()
    return troublesOf(given, logged, when).map(({ text, at }) => (at === null ? text : `${at} ${text}`))
  }
  const index = (last_error?: string) => ({
    path: "",
    messages: 1,
    background: { failures: 0, ...(last_error === undefined ? {} : { last_error }) },
  })

  test("are none when all is well", async () => {
    expect(await texts()).toEqual([])
    expect(await texts(status({ history_index: index(), mcp: mcp(server("files", "connected")) }), errors())).toEqual(
      [],
    )
  })

  test("that last come first: search, and servers of tools", async () => {
    expect(await texts(status({ history_index: { error: "no space" } }))).toEqual([
      "Search doesn’t find new messages: no space",
    ])
    const servers = mcp(
      server("files", "connected"),
      server("web", "unavailable", { last_error: "refused" }),
      server("notes", "retrying", { next_retry_at: "9:00" }),
      server("mail", "invalid"),
    )
    expect(await texts(status({ history_index: index("locked"), mcp: servers }))).toEqual([
      "Search doesn’t find new messages: locked",
      "The MCP server web can’t be reached: refused",
      "The MCP server notes can’t be reached. It’s tried again at 9:00",
      "The MCP server mail isn’t set up right",
    ])
  })

  test("that passed come after, the latest first", async () => {
    const halt = { character: "ada", model: "anthropic:opus", reason: "too dear", at: "2" }
    const fallback = {
      timestamp: "4",
      provider: "openai",
      model: "openai:gpt",
      character: "ada",
      from_key: "Work",
      kind: "",
      reason: "",
    }
    const log = errors({
      errors: { count: 1, recent: [{ timestamp: "3", error_type: "", message: "It broke.", context: "" }] },
      key_fallbacks: {
        count: 2,
        recent: [fallback, { ...fallback, timestamp: "1", to_key: "Home", reason: "expired" }],
      },
    })
    const halts = [halt, { ...halt, character: "bo", reason: "too cold" }]
    expect(await texts(status({ keepalive_halts: halts, history_index: { error: "no space" } }), log)).toEqual([
      "Search doesn’t find new messages: no space",
      "4 OpenAI’s key “Work” didn’t work for gpt. There was no other key to try.",
      "3 It broke.",
      "2 Stopped keeping the cache warm for opus: too dear",
      "1 OpenAI’s key “Work” didn’t work for gpt: expired. “Home” was used instead.",
    ])
  })
})

describe("what a character is used to", () => {
  const hours = (kinds: Record<number, "peak" | "trough">, enough = true) =>
    status({
      activity: {
        hour_histogram: [],
        hour_classifications: Array.from({ length: 24 }, (_, hour) => kinds[hour] ?? "normal"),
        has_sufficient_heatmap: enough,
        engagement_score: 0,
        sessions_per_day: 0,
        message_count: 0,
      },
    })

  test("is told once there's enough to tell", async () => {
    const { activeHours } = await diagnostics()
    expect(activeHours(status())).toBeUndefined()
    expect(activeHours(hours({}, false))).toBe("Not enough messages yet to tell")
    const both = activeHours(hours({ 20: "peak", 21: "peak", 3: "trough" }))
    expect(both).toMatch(/^Mostly .+, hardly ever .+$/)
    expect(activeHours(hours({ 20: "peak" }))).toMatch(/^Mostly [^,]+$/)
    expect(activeHours(hours({ 3: "trough" }))).toMatch(/^Hardly ever [^,]+$/)
    expect(activeHours(hours({}))).toBe("")
  })

  test("includes how many requests are left, where the provider says so", async () => {
    const { useRequestsLeft } = await diagnostics()
    const reading = { host: "api.test", observed_at: "" }
    const full = { ...reading, requests_remaining: 1500, requests_limit: 2000, resets_at: "9:00" }
    page.answer({
      usage: usageSummary({
        rate_limits: [full, { ...reading, requests_remaining: 1 }, { ...reading, requests_limit: 1 }],
      }),
    })
    expect((await page.hook(useRequestsLeft)).result.current).toEqual([
      { host: "api.test", left: "1.5K of 2K", until: "9:00" },
    ])
    page.client.clear()
    page.answer(() => undefined)
    expect((await page.hook(useRequestsLeft)).result.current).toEqual([])
  })

  test("includes what search can find, and the servers of tools", async () => {
    const { searchable, serversInUse } = await diagnostics()
    const background = { failures: 0 }
    expect([
      searchable(status()),
      searchable(status({ history_index: { error: "no space" } })),
      searchable(status({ history_index: { path: "", messages: 2, background } })),
    ]).toEqual([undefined, undefined, "2 messages"])
    const servers = mcp(
      server("files", "connected", { connected_tools: 2 }),
      server("web", "unavailable"),
      server("notes", "connected"),
    )
    expect([serversInUse(status({ mcp: servers })), serversInUse(status())]).toEqual([
      "files (2 tools), notes (1 tool)",
      "",
    ])
  })
})

describe("requests from this browser", () => {
  test("are read every ten seconds, without the ones nobody asked for", async () => {
    const { useSentRequests } = await diagnostics()
    daemonRequests.push(sent("a"), sent("b", { operation: "mark_thread_read" }))
    const { result } = await page.hook(useSentRequests)
    expect(result.current.sent?.map(({ rid }) => rid)).toEqual(["a"])
    expect(page.asking(["requests"])).toMatchObject({ refetchInterval: 10_000 })
    page.swap(globalThis, "fetch", () => Promise.reject(new Error("Offline")))
    await page.acting(() => page.client.refetchQueries())
    expect([result.current.error?.message, page.error()]).toEqual(["Offline", ""])
  })

  test("that Shore knows about are no longer uncertain", async () => {
    const { useSentRequests } = await diagnostics()
    daemonRequests.push(sent("known", { phase: "uncertain" }), sent("lost", { phase: "uncertain" }))
    await page.acting(() => {
      for (const rid of ["known", "lost"])
        page.shore.requests.submit("message", { text: "Hello" }, { rid }).catch(() => undefined)
    })
    await page.lose()
    await page.comeBack()
    const uncertain = () => page.shore.workspace.getSnapshot().uncertain.map(({ rid }) => rid)
    expect(uncertain()).toEqual(["known", "lost"])
    daemonRequests.splice(1)
    await page.hook(useSentRequests)
    expect(uncertain()).toEqual(["lost"])
  })

  test("can be forgotten", async () => {
    const { forgetRequest } = await diagnostics()
    const asked: string[] = []
    page.swap(globalThis, "fetch", (path: string) => {
      asked.push(path)
      return Promise.resolve(Response.json({}))
    })
    using told = spyOn(page.shore.workspace, "acknowledge")
    await forgetRequest(sent("r1", { id: "7" }))
    expect(asked).toEqual(["/api/requests/7/acknowledge"])
    expect(told).toHaveBeenCalledWith("r1")
  })

  test("say how they ended", async () => {
    const { outcomeOf, wentWrong } = await diagnostics()
    const phases = ["running", "uncertain", "completed", "failed", "cancelled", "superseded"] as const
    expect(phases.map((phase) => outcomeOf(sent("a", { phase })))).toEqual([
      "Still going",
      "The connection dropped before it finished. See whether it happened before you try again.",
      "Done",
      "It didn’t work",
      "Stopped",
      "Replaced by a newer one",
    ])
    const error = { code: "busy" as const, message: "Busy." }
    expect(outcomeOf(sent("a", { phase: "failed", error }))).toBe("Busy.")
    expect(phases.filter((phase) => wentWrong(sent("a", { phase })))).toEqual(["uncertain", "failed"])
  })
})
