import { describe, expect, test } from "bun:test"
import type { AttemptMarks, MarkKind, MarkView } from "../../src/ui/data/types.ts"
import { message } from "./made-up.ts"
import { HOLD, refusal, useShore } from "./shore.ts"

const page = useShore()

const marks = () => import("../../src/ui/data/marks.ts")

const answer = (msg_id: string, more = {}) => message(msg_id, { role: "assistant", ...more })

const mark = (kind: MarkKind, phrase: string | null = null): MarkView => ({
  kind,
  phrase,
  reason: null,
  tags: [],
  at: "2026-12-01T10:00:00Z",
})

const attempt = (position: number, shown: boolean, given: MarkView[] = []): AttemptMarks => ({
  position,
  shown,
  attempt: `attempt ${position}`,
  asked: null,
  marks: given,
})

const listing = (attempts: AttemptMarks[]) => ({
  marks: ({ refs }: { refs: string[] }) => ({
    like_tags: ["warm"],
    dislike_tags: ["too long"],
    replies: refs.map((ref) => ({ ref, attempts })),
  }),
  mark: ({
    ref,
    position,
    kind,
    phrase = null,
  }: {
    ref: string
    position: number
    kind: MarkKind
    phrase?: string | null
  }) => ({
    ref,
    position,
    attempt: "new",
    phrase,
    changed: true,
    marks: [mark(kind, phrase)],
  }),
  unmark: ({ ref, position }: { ref: string; position: number }) => ({
    ref,
    position,
    attempt: "new",
    phrase: null,
    changed: true,
    marks: [],
  }),
})

const wanting = async (messages: ReturnType<typeof message>[], attempts: AttemptMarks[]) => {
  const { useWantedMarks } = await marks()
  page.answer(listing(attempts))
  await page.hook(useWantedMarks, messages)
}

describe("ratings", () => {
  test("are read for the answers in view, once the thread is open", async () => {
    const { shownPosition, useMarks, useReasons } = await marks()
    const reply = answer("read", { alt_index: 1, alt_count: 2 })
    await page.lose()
    await wanting([message("asked"), reply], [attempt(1, false), attempt(2, true, [mark("like")])])
    expect(page.asked("marks")).toEqual([])
    const { result } = await page.hook(() => ({ shown: useMarks(reply), first: useMarks(reply, 1) }))
    const reasons = await page.hook(() => [useReasons("like"), useReasons("dislike")])
    expect(result.current).toEqual({ shown: undefined, first: undefined })
    expect(shownPosition(reply, undefined)).toBe(2)

    await page.comeBack()
    expect(page.asked("marks")).toEqual([{ refs: ["read"] }])
    const { shown, first } = result.current
    expect([shown?.position, first?.position]).toEqual([2, 1])
    expect(reasons.result.current).toEqual([["warm"], ["too long"]])
    expect([shownPosition(reply, first), shownPosition(answer("m"), undefined)]).toEqual([1, 1])
  })

  test("are read once for each visit to a thread", async () => {
    const reply = answer("visited")
    await wanting([reply], [])
    await wanting([reply], [])
    expect(page.asked("marks").length).toBe(1)
    await page.open({ selected_thread: "other" })
    await wanting([reply], [])
    expect(page.asked("marks").length).toBe(2)
  })

  test("aren't read while another thread is opening", async () => {
    page.answer(() => HOLD)
    await page.acting(() => {
      void refusal(page.shore.workspace.openThread("other"))
    })
    const { useWantedMarks } = await marks()
    await page.hook(useWantedMarks, [answer("opening")])
    expect(page.asked("marks")).toEqual([])
  })

  test("are given once, and then ask for the reasons", async () => {
    const { rate, stopExplaining, useExplaining } = await marks()
    const reply = answer("rated")
    const rated = { message: reply, position: 1, place: "row" as const }
    await wanting([reply], [attempt(1, true)])
    const { result } = await page.hook(() => [
      useExplaining(rated),
      useExplaining({ ...rated, position: 2 }),
      useExplaining({ ...rated, place: "dialog" }),
      useExplaining({ ...rated, message: answer("other") }),
    ])
    const asking = () => result.current.map((editing) => editing !== undefined)
    await page.acting(() => rate(rated, "like"))
    expect(page.asked("mark")).toEqual([{ ref: "rated", position: 1, kind: "like" }])
    expect(asking()).toEqual([true, false, false, false])
    await page.acting(stopExplaining)
    expect(asking()).toEqual([false, false, false, false])
    await page.acting(() => rate(rated, "like"))
    expect([page.asked("mark").length, asking()[0]]).toEqual([1, true])
    await page.acting(() => rate(rated, "dislike"))
    expect(page.asked("mark").length).toBe(2)
  })

  test("of a phrase are found again however it's marked up", async () => {
    const { ratePhrase, useExplaining } = await marks()
    const reply = answer("phrased")
    await wanting([reply], [attempt(1, true, [mark("like", "the sea"), mark("like")])])
    const { result } = await page.hook(useExplaining, { message: reply, position: 1, place: "row" as const })
    await page.acting(() => ratePhrase(reply, "like", "the **sea**"))
    expect([page.asked("mark"), result.current?.phrase]).toEqual([[], "the sea"])
    await page.acting(() => ratePhrase(reply, "like", "a gull"))
    expect(page.asked("mark")).toEqual([{ ref: "phrased", position: 1, kind: "like", phrase: "a gull" }])
    expect(result.current?.phrase).toBe("a gull")
    await page.acting(() => ratePhrase(reply, "dislike", "a gull"))
    expect(page.asked("mark").length).toBe(2)
  })

  test("can say why, and can be taken back", async () => {
    const { explain, giveReasons, unrate, useExplaining, useMarks, wholeMark } = await marks()
    const reply = answer("why")
    const rated = { message: reply, position: 1, place: "row" as const }
    await wanting([reply], [attempt(1, true, [mark("like")])])
    const { result } = await page.hook(() => ({ asking: useExplaining(rated), mark: wholeMark(useMarks(reply)) }))
    const why = { kind: "like" as const, tags: ["warm"], reason: "Kind" }
    await page.acting(() => explain(rated, null))
    expect(result.current.asking).toBeDefined()
    await page.acting(() => giveReasons(rated, null, why))
    expect(result.current.asking).toBeUndefined()
    await page.acting(() => giveReasons(rated, "the sea", why))
    expect(page.asked("mark")).toEqual([
      { ref: "why", position: 1, ...why },
      { ref: "why", position: 1, phrase: "the sea", ...why },
    ])
    await page.acting(() => unrate(rated, "the sea"))
    await page.acting(() => unrate(rated, null))
    expect(page.asked("unmark")).toEqual([
      { ref: "why", position: 1, phrase: "the sea" },
      { ref: "why", position: 1 },
    ])
    expect(result.current.mark).toBeUndefined()
  })
})
