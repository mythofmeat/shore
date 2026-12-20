import { describe, expect, mock, spyOn, test } from "bun:test"
import type { RunningWork, ThreadView } from "../../src/ui/data/types.ts"
import { project, thread } from "./made-up.ts"
import { HOLD, refusal, settled, useShore } from "./shore.ts"

const page = useShore()

const live = () => import("../../src/ui/data/live.ts")

const showThreads = async (...threads: ThreadView[]) => {
  page.answer({ list_threads: { character: "ada", threads, current: "story" } })
  await page.acting(() => page.shore.workspace.refreshThreads())
}

const focused = (is: boolean) => {
  const spy = spyOn(document, "hasFocus").mockReturnValue(is)
  return { [Symbol.dispose]: () => spy.mockRestore() }
}

describe("addresses", () => {
  test("a thread's address leads back to it, whatever it's called", async () => {
    const { placeIn, threadAddress } = await import("../../src/ui/data/addresses.ts")
    const address = threadAddress("Ada L", "tea & cake/1")
    expect(address).toBe("/v4/c/Ada%20L/t/tea%20%26%20cake%2F1")
    expect(placeIn(address)).toEqual({ character: "Ada L", thread: "tea & cake/1" })
  })

  test("other addresses say what they can", async () => {
    const { placeIn } = await import("../../src/ui/data/addresses.ts")
    expect(placeIn("/v4/c/ada/new")).toEqual({ character: "ada", thread: null })
    expect(placeIn("/v4/settings/usage")).toEqual({ character: null, thread: null })
    expect(placeIn("/workspace/ada/story")).toEqual({ character: null, thread: null })
  })
})

describe("what's open", () => {
  test("the open thread is read again only while it's still open", async () => {
    const { readAgain, workspace } = page.shore
    page.answer(() => HOLD)
    const asked = async (character: string, thread: string | null) => {
      void refusal(readAgain(character, thread))
      await settled()
      return page.asked("switch_thread")
    }
    expect([await asked("bo", "story"), await asked("ada", "other"), await asked("ada", null)]).toEqual([[], [], []])
    expect(await asked("ada", "story")).toEqual([{ name: "story", resync: true }])
    void refusal(workspace.openThread("other"))
    await settled()
    const before = page.asked("switch_thread").length
    expect((await asked("ada", "story")).length).toBe(before)
  })

  test("the open character, thread and project are known, and change when Shore says so", async () => {
    const { useCharacter, useProject, useReady, useThread } = await live()
    page.answer({
      list_projects: {
        character: "ada",
        projects: [project("garden", { name: "Garden" })],
      },
    })
    await page.acting(() => page.shore.workspace.refreshProjects())
    const { result } = await page.hook(() => ({
      ready: useReady(),
      character: useCharacter(),
      thread: useThread("story")?.id,
      nothing: useThread("gone"),
      project: useProject("garden")?.name,
    }))
    expect(result.current).toEqual({
      ready: true,
      character: "ada",
      thread: "story",
      nothing: undefined,
      project: "Garden",
    })
    await showThreads(thread("other"))
    expect(result.current.thread).toBeUndefined()
  })

  test("before anything is open there's no character", async () => {
    const { useCharacter } = await live()
    const { workspace } = page.shore
    const before = workspace.getSnapshot()
    const { createStore } = await import("zustand/vanilla")
    expect(createStore(() => before).getState().character).toBe("ada")
    const { result } = await page.hook(() => useCharacter())
    await page.open({ selected_character: null, selected_thread: null })
    expect(result.current).toBe("")
  })

  test("a thread that's being answered or summed up says so", async () => {
    const { useDoing } = await live()
    const { result } = await page.hook(() => ["story", "other"].map((id) => useDoing()({ id })))
    expect(result.current).toEqual([undefined, undefined])
    await page.acting(() => void page.shore.requests.submit("regen", { stream: true }))
    expect(result.current).toEqual(["replying", undefined])
    const [{ rid } = {}] = page.sent("regen")
    await page.receive({ type: "request_finished", rid, outcome: "cancelled" })
    expect(result.current).toEqual([undefined, undefined])

    const work: RunningWork = {
      kind: "compaction",
      character: "ada",
      thread: "other",
      started_at: "2026-12-01T10:00:00Z",
      running_secs: 2,
    }
    await page.receive({ type: "running_changed", work: [work] })
    expect(result.current).toEqual([undefined, "compacting"])
  })

  test("what's being looked at follows the window", async () => {
    const { useLooking } = await live()
    using _ = focused(true)
    const { result } = await page.hook(() => [useLooking(), useLooking("other")])
    expect(result.current).toEqual([
      { open: "story", shown: "story", focused: true },
      { open: "story", shown: "other", focused: true },
    ])
    for (const [event, is] of [
      ["blur", false],
      ["focus", true],
    ] as const) {
      using _now = focused(is)
      await page.acting(() => dispatchEvent(new Event(event)))
      expect(result.current[0]?.focused).toBe(is)
    }
  })

  test("a window nobody watches any more isn't listened to", async () => {
    const { useWindowFocused } = await live()
    const removed = spyOn(globalThis, "removeEventListener")
    const { unmount } = await page.hook(() => useWindowFocused())
    unmount()
    const events = removed.mock.calls.map(([event]) => event)
    expect([events.includes("focus"), events.includes("blur")]).toEqual([true, true])
    removed.mockRestore()
  })
})

describe("the window's title", () => {
  test("it says what's open, and how much is new", async () => {
    const { useTitle } = await import("../../src/ui/data/title.ts")
    using _ = focused(false)
    const { rerender } = await page.hook((names: string[]) => useTitle(...names), ["Story", "Ada"])
    expect(document.title).toBe("Story · Ada")
    rerender(["", "Ada"])
    expect(document.title).toBe("Ada · Shore")
    rerender([])
    expect(document.title).toBe("Shore")
    await showThreads(thread("story"), thread("other", { unread: 3 }))
    expect(document.title).toBe("(3) Shore")
    await showThreads(thread("story"), thread("other", { unread: 1 }))
    expect(document.title).toBe("(1) Shore")
  })
})

describe("menus", () => {
  test("one is open at a time, and a key that opens it closes it too", async () => {
    const { openMenu, toggleMenu, useMenu } = await import("../../src/ui/data/open.ts")
    const { result } = await page.hook(() => ({ search: useMenu("search"), model: useMenu("model") }))
    const open = () => [result.current.search.open, result.current.model.open]
    expect(open()).toEqual([false, false])
    await page.acting(() => toggleMenu("search"))
    expect(open()).toEqual([true, false])
    await page.acting(() => result.current.model.setOpen(true))
    expect(open()).toEqual([false, true])
    await page.acting(() => result.current.model.setOpen(false))
    expect(open()).toEqual([false, false])
    await page.acting(() => toggleMenu("search"))
    await page.acting(() => toggleMenu("search"))
    expect(open()).toEqual([false, false])
    openMenu(undefined)
  })
})

describe("pausing", () => {
  test("it's paused and resumed by asking Shore", async () => {
    const { usePause } = await import("../../src/ui/data/pause.ts")
    let halted = false
    page.answer({
      halt: ({ on }: { on?: boolean }) => {
        halted = on ?? halted
        return halted ? { halted, since: "2026-12-01T10:00:00Z" } : { halted }
      },
    })
    const { result } = await page.hook(() => usePause())
    expect(result.current).toMatchObject({ paused: false, since: undefined, disabled: false })
    await page.acting(() => result.current.pause())
    expect(result.current).toMatchObject({ paused: true, since: "2026-12-01T10:00:00Z", disabled: false })
    await page.acting(() => result.current.resume())
    expect(result.current.paused).toBe(false)
    expect(page.asked("halt")).toEqual([{ on: true }, { on: false }])
  })

  test("there's nothing to press while it's being asked", async () => {
    const { usePause } = await import("../../src/ui/data/pause.ts")
    const { HOLD } = await import("./shore.ts")
    const { result } = await page.hook(() => usePause())
    page.answer({ halt: HOLD })
    await page.acting(() => result.current.pause())
    expect(result.current.disabled).toBe(true)
    await page.acting(() => page.socket.cancelUnfinished())
    expect(result.current.disabled).toBe(false)
  })

  test("there's nothing to press while Shore can't be reached", async () => {
    const { usePause } = await import("../../src/ui/data/pause.ts")
    const { result } = await page.hook(() => usePause())
    await page.lose()
    expect(result.current.disabled).toBe(true)
    await page.comeBack()
    expect(result.current.disabled).toBe(false)
  })
})

describe("going back to v3", () => {
  test("the thread stays open, and the choice is kept", async () => {
    const { switchToV3 } = await import("../../src/ui/data/version.ts")
    const went = mock((_to: string) => undefined)
    const assign = spyOn(location, "assign").mockImplementation((to) => went(String(to)))
    try {
      switchToV3()
      expect(localStorage.getItem("shore.interface")).toBe("v3")
      await page.open({ selected_thread: null })
      switchToV3()
      await page.open({ selected_character: null, selected_thread: null })
      switchToV3()
      expect(went.mock.calls.map(([to]) => to)).toEqual(["/workspace/ada/story", "/workspace/ada/main", "/"])
    } finally {
      assign.mockRestore()
      localStorage.removeItem("shore.interface")
    }
  })
})

describe("signing in", () => {
  const starting = async (hash: string) => {
    const { start } = await import("../../src/ui/data/session.ts")
    const { connection } = page.shore
    const connecting = spyOn(connection, "connect").mockImplementation(() => undefined)
    const signing = spyOn(connection, "signIn").mockImplementation(() => Promise.reject(new Error("expired")))
    const before = location.href
    try {
      history.replaceState({ kept: true }, "", `/v4/c/ada/t/story?x=1${hash}`)
      start()
      await Bun.sleep(1)
      return {
        connected: connecting.mock.calls.length,
        signed: signing.mock.calls,
        address: location.pathname + location.search + location.hash,
        state: history.state as unknown,
      }
    } finally {
      history.replaceState(null, "", before)
      connecting.mockRestore()
      signing.mockRestore()
    }
  }

  test("a page opened normally just connects", async () => {
    expect(await starting("#elsewhere")).toEqual({
      connected: 1,
      signed: [],
      address: "/v4/c/ada/t/story?x=1#elsewhere",
      state: { kept: true },
    })
  })

  test("a sign-in link is used once and taken out of the address", async () => {
    const code = "a".repeat(43)
    const { connected, signed, address, state } = await starting(`#login=${code}`)
    expect({ connected, address, state }).toEqual({
      connected: 0,
      address: "/v4/c/ada/t/story?x=1",
      state: { kept: true },
    })
    expect(signed).toEqual([
      [{ code }, "This sign-in link has expired or was already used. Sign in with the password instead."],
    ])
  })
})
