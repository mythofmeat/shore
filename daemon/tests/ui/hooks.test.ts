import { afterEach, describe, expect, mock, setSystemTime, test } from "bun:test"
import { freshCopy, useShore } from "./shore.ts"

const page = useShore()

afterEach(() => {
  setSystemTime()
})

describe("dates", () => {
  test("are seen from today, and again from tomorrow once it's midnight", async () => {
    const every = mock((_work: () => void, _after: number) => 0)
    page.swap(globalThis, "setInterval", every)
    setSystemTime(new Date(2026, 11, 20, 23, 59))
    const { useDates } = await freshCopy<typeof import("../../src/ui/hooks/use-dates.ts")>(
      "../../src/ui/hooks/use-dates.ts",
    )
    const { result } = await page.hook(useDates)
    const noon = new Date(2026, 11, 20, 12).toISOString()
    const first = result.current
    expect(first.dayName(noon)).toBe("Today")
    const [look, after] = every.mock.calls[0] ?? []
    expect(after).toBe(30_000)
    await page.acting(() => look?.())
    expect(result.current).toBe(first)
    setSystemTime(new Date(2026, 11, 21, 0, 0))
    await page.acting(() => look?.())
    expect(result.current.dayName(noon)).toBe("Yesterday")
  })
})

describe("a phone", () => {
  test("is known by its width, also when that changes", async () => {
    const listeners = new Set<() => void>()
    const screen = {
      matches: false,
      addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
    }
    const asked = mock((_query: string) => screen)
    page.swap(window, "matchMedia", asked)
    const { useIsMobile } = await freshCopy<typeof import("../../src/ui/hooks/use-mobile.ts")>(
      "../../src/ui/hooks/use-mobile.ts",
    )
    expect(asked.mock.calls).toEqual([["(max-width: 767px)"]])
    const { result, unmount } = await page.hook(useIsMobile)
    expect(result.current).toBe(false)
    screen.matches = true
    await page.acting(() => {
      for (const listener of listeners) listener()
    })
    expect(result.current).toBe(true)
    unmount()
    expect(listeners.size).toBe(0)
  })
})
