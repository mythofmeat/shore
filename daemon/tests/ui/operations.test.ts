import { describe, expect, test } from "bun:test"
import type { Asking } from "../../src/ui/data/operations.ts"
import { HOLD, refusal, useShore } from "./shore.ts"

const page = useShore()

const operations = () => import("../../src/ui/data/operations.ts")

const projects = (...names: string[]) => ({
  character: "ada",
  projects: names.map((name) => ({
    id: name,
    name,
    files: [],
    created_at: "2026-11-01T00:00:00Z",
    created_by: "user",
    history: [],
  })),
})

const fail = () => {
  throw new Error("It broke.")
}

const questions = () => page.asked("list_reminders").length

describe("asking Shore something", () => {
  test("the answer arrives, and is asked for again when what's open changes", async () => {
    const { useOperation } = await operations()
    const { result } = await page.hook(() => useOperation("list_projects", {}).data?.projects.map(({ name }) => name))
    expect(result.current).toEqual([])
    page.answer({ list_projects: projects("Garden") })
    await page.open({ selected_thread: "other" })
    expect(result.current).toEqual(["Garden"])
  })

  test("the last answer stays until the next one is there", async () => {
    const { useOperation } = await operations()
    page.answer({ list_projects: projects("Garden") })
    const { result, rerender } = await page.hook(
      (after: number) => useOperation("list_projects", {}, { after: [after] }).data?.projects.length,
      1,
    )
    page.answer({ list_projects: HOLD })
    await page.acting(() => rerender(2))
    expect(result.current).toBe(1)
    expect(page.asked("list_projects")).toHaveLength(2)
  })

  test("nothing is asked until it's wanted, and then as often as wanted", async () => {
    const { useOperation } = await operations()
    const { rerender } = await page.hook(
      (asking: Asking<"list_reminders">) => useOperation("list_reminders", {}, asking),
      {
        enabled: false,
      },
    )
    expect(questions()).toBe(0)
    await page.acting(() => rerender({}))
    expect(questions()).toBe(1)
    expect(page.asking(["list_reminders", {}, "ada", "story"])).toMatchObject({ refetchInterval: false })
    await page.acting(() => Bun.sleep(30))
    expect(questions()).toBe(1)
    await page.acting(() => rerender({ every: 10 }))
    await page.acting(() => Bun.sleep(45))
    expect(questions()).toBeGreaterThan(2)
  })

  test("how often can depend on what came back", async () => {
    const { useOperation } = await operations()
    const { result } = await page.hook(
      () =>
        useOperation(
          "list_projects",
          {},
          { every: (data) => (data !== undefined && data.projects.length < 2 ? 10 : false) },
        ).data?.projects.length,
    )
    expect(result.current).toBe(0)
    page.answer({ list_projects: projects("Garden", "Attic") })
    await page.acting(() => Bun.sleep(45))
    expect(result.current).toBe(2)
    const asked = page.asked("list_projects").length
    await page.acting(() => Bun.sleep(45))
    expect(page.asked("list_projects")).toHaveLength(asked)
  })

  test("trouble is shown once, and only where the page doesn't show it itself", async () => {
    const { useOperation } = await operations()
    page.answer({ list_reminders: fail })
    await page.hook(() => useOperation("list_reminders", {}))
    expect(page.error()).toBe("It broke.")
    expect(questions()).toBe(1)
    page.shore.workspace.dismissError()
    const { result } = await page.hook(() => useOperation("list_reminders", {}, { saysItself: true, after: ["it"] }))
    expect(result.current.error?.message).toBe("It broke.")
    expect(page.error()).toBe("")
  })

  test("a lost connection isn't trouble: questions wait until it's back", async () => {
    const { useOperation } = await operations()
    page.answer({ list_reminders: HOLD })
    await page.hook(() => useOperation("list_reminders", {}))
    await page.lose()
    expect(page.error()).toBe("")
    const { result: later } = await page.hook(() => useOperation("list_projects", {}, { after: ["later"] }))
    expect(later.current.fetchStatus).toBe("paused")
    page.answer({ list_projects: projects("Garden") })
    await page.comeBack()
    expect(later.current.data?.projects).toHaveLength(1)
    expect(questions(), "the one that was cut off is asked again").toBeGreaterThan(0)
    expect(page.error()).toBe("")
  })

  test("looking at the window again doesn't ask again", async () => {
    const { useOperation } = await operations()
    await page.hook(() => useOperation("list_reminders", {}))
    await page.acting(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })))
    expect(questions()).toBe(1)
  })
})

describe("changing something", () => {
  test("everything that's shown is asked for again", async () => {
    const { useAction, useOperation } = await operations()
    const { result } = await page.hook(() => {
      useOperation("list_reminders", {})
      return useAction((name: string) => page.shore.run("create_project", { name }))
    })
    page.answer({ create_project: projects("Garden") })
    await page.acting(() => result.current.mutate("Garden"))
    expect(page.asked("create_project")).toEqual([{ name: "Garden" }])
    expect(questions()).toBe(2)
    expect(page.error()).toBe("")
  })

  test("trouble is shown, and what's shown is asked for again all the same", async () => {
    const { useAction, useOperation } = await operations()
    const { result } = await page.hook(() => {
      useOperation("list_reminders", {})
      return {
        loud: useAction(() => Promise.reject(new Error("No."))),
        quiet: useAction(() => Promise.reject(new Error("Not that.")), { saysItself: true }),
      }
    })
    await page.acting(() => result.current.loud.mutate())
    expect(page.error()).toBe("No.")
    expect(questions()).toBe(2)
    page.shore.workspace.dismissError()
    await page.acting(() => result.current.quiet.mutate())
    expect(page.error()).toBe("")
    expect(result.current.quiet.error?.message).toBe("Not that.")
  })

  test("trouble nobody is there to show any more is told about after all", async () => {
    const { useAction } = await operations()
    const { promise, reject } = Promise.withResolvers<void>()
    const { result, unmount } = await page.hook(() => useAction(() => promise, { saysItself: true }))
    await page.acting(() => result.current.mutate())
    unmount()
    await page.acting(() => reject(new Error("Too late.")))
    expect(page.error()).toBe("Too late.")
  })

  test("it's tried even while Shore can't be reached, so it says why not", async () => {
    const { useAction } = await operations()
    const { result } = await page.hook(() =>
      useAction(() => page.shore.run("create_project", { name: "Garden" }), { saysItself: true }),
    )
    await page.lose()
    await page.acting(() => result.current.mutate())
    expect(result.current.error?.message).toBe("Wait for Shore to reconnect before sending")
    await page.comeBack()
  })
})

test("a question that fails says why", async () => {
  page.answer({ list_reminders: fail })
  expect(await refusal(page.shore.run("list_reminders", {}))).toBe("It broke.")
})
