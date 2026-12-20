import { afterEach, beforeEach } from "bun:test"
import type { QueryClient } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import type { ConversationPage, SegmentSummary } from "../../src/protocol/operations.ts"
import { messageOf } from "../../src/ui/data/words.ts"
import {
  catalogue,
  connect,
  FakeSocket,
  forgetKeptSettings,
  HELLO,
  HISTORY,
  LISTING,
  replace,
  type Answer,
} from "../dom/daemon.ts"
import { useDom } from "../dom/dom.ts"

export { daemonRequests, HOLD, keptSettings } from "../dom/daemon.ts"

type Frame = Record<string, unknown>
type Shore = typeof import("../../src/ui/data/shore.ts")
type Library = typeof import("@testing-library/react/pure")

const here = { character: "ada", thread: "story" }

const began = "2026-11-01T00:00:00Z"

export const part = (index: number, more: Partial<SegmentSummary> = {}): SegmentSummary => ({
  index,
  first_message_at: began,
  last_message_at: began,
  compacted_at: began,
  turn_count: 1,
  excluded: false,
  label: null,
  note: null,
  memory_before: null,
  memory_after: null,
  handover: null,
  ...more,
})

export const partPage = (index: number, more: Partial<ConversationPage> = {}): ConversationPage => ({
  messages: [],
  cursor: 0,
  next_before: 0,
  has_more_before: false,
  total_turns: 1,
  handover: null,
  segment: part(index),
  previous_segment: null,
  next_segment: null,
  ...more,
})

const TURNS = 5

export async function settled(turns = TURNS): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve)
  await promise
  if (turns > 1) await settled(turns - 1)
}

export const refusal = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (error: unknown) => messageOf(error),
  )

let copies = 0

export async function freshCopy<Module>(path: string): Promise<Module> {
  copies += 1
  return (await import(`${path}?copy=${copies}`)) as Module
}

export const answers =
  (given: Record<string, unknown>): Answer =>
  ({ name, args }) => {
    const answer = given[String(name)]
    return typeof answer === "function" ? (answer as (asked: unknown) => unknown)(args) : answer
  }

export function useShore(url = "http://shore.test:7340/v4/c/ada/t/story") {
  const lasting: (() => void)[] = []
  const swapped: (() => void)[] = []
  let shore: Shore | undefined
  let library: Library | undefined
  let client: QueryClient | undefined
  let socket: FakeSocket | undefined
  let since = 0
  let answer: Answer = catalogue

  const ready = <Value>(value: Value | undefined): Value => {
    if (value === undefined) throw new Error("Shore isn’t connected yet")
    return value
  }

  const show = (frame: Frame = {}) =>
    ready(socket).receive({
      ...HISTORY,
      selected_character: here.character,
      selected_thread: here.thread,
      ...frame,
    })

  const listing = (request: Frame) => {
    const { name = "" } = request["args"] as { name?: string }
    switch (request["name"]) {
      case "switch_thread":
        queueMicrotask(() => show({ selected_thread: name }))
        return { character: here.character, thread: name, changed: true }
      case "create_thread":
      case "thread_effort":
        return LISTING
      default:
        return catalogue(request)
    }
  }

  useDom(url, {
    start: async () => {
      Object.assign(globalThis, { SHORE_WEB_CONTRACT: "c1", SHORE_WEB_PROTOCOL: 2 })
      forgetKeptSettings()
      shore = await import("../../src/ui/data/shore.ts")
      socket = await connect(shore.connection, lasting, (request) => answer(request) ?? listing(request))
      library = await import("@testing-library/react/pure")
      ;({ client } = await import("../../src/ui/data/operations.ts"))
    },
    stop: () => {
      shore?.connection.stop()
      for (const restore of lasting.splice(0).toReversed()) restore()
      for (const key of ["SHORE_WEB_CONTRACT", "SHORE_WEB_PROTOCOL"]) Reflect.deleteProperty(globalThis, key)
    },
  })

  beforeEach(() => {
    since = ready(socket).sent.length
  })

  afterEach(async () => {
    ready(library).cleanup()
    for (const restore of swapped.splice(0).toReversed()) restore()
    answer = catalogue
    ready(client).clear()
    ready(socket).cancelUnfinished()
    show({ selected_thread: "between tests" })
    show()
    await settled(2)
    ready(shore).workspace.dismissError()
    const { status, detail } = ready(shore).connection
    if (status !== "ready") throw new Error(`the test lost the connection (${status}): ${detail}`)
  })

  const sent = (type?: string) =>
    ready(socket)
      .sent.slice(since)
      .filter((frame) => type === undefined || frame["type"] === type)

  const acting = async (work: () => unknown) => {
    const { act } = ready(library)
    for (const step of [work, settled, settled]) {
      await act(async () => {
        await step()
        await settled()
      })
    }
  }

  return {
    sent,
    acting,
    asked: (operation: string) =>
      sent("command")
        .filter(({ name }) => name === operation)
        .map(({ args }) => args),
    answer: (next: Answer | Record<string, unknown>) => {
      answer = typeof next === "function" ? next : answers(next)
    },
    error: () => ready(shore).workspace.getSnapshot().error,
    asking: (queryKey: unknown[]) => ready(client).getQueryCache().find({ queryKey })?.observers[0]?.options,
    show,
    swap: (target: object, key: string, value: unknown) => replace(swapped, target, key, value),
    open: (frame?: Frame) => acting(() => show(frame)),
    receive: (frame: Frame) => acting(() => ready(socket).receive(frame)),
    lose: () => acting(() => ready(socket).fire("close", { code: 1006 })),
    comeBack: () =>
      acting(async () => {
        ready(shore).connection.reconnect()
        await settled()
        const next = FakeSocket.opened.at(-1)
        if (next === undefined || next === socket) throw new Error("the page didn’t reconnect")
        next.answer = ready(socket).answer
        socket = next
        since = 0
        next.fire("open")
        next.receive(HELLO)
        next.receive(HISTORY)
      }),
    hook: async <Result, Props = undefined>(use: (props: Props) => Result, props?: NoInfer<Props>) => {
      const { QueryClientProvider } = await import("@tanstack/react-query")
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: ready(client) }, children)
      const shown = ready(library).renderHook(use, { wrapper, ...(props === undefined ? {} : { initialProps: props }) })
      await acting(() => undefined)
      return shown
    },
    get shore() {
      return ready(shore)
    },
    get socket() {
      return ready(socket)
    },
    get library() {
      return ready(library)
    },
    get client() {
      return ready(client)
    },
  }
}
