import { describe, expect, test } from "bun:test"
import { bySoonest } from "../../src/ui/data/wakes.ts"
import type { ReminderView } from "../../src/ui/data/types.ts"
import { datesSeenOn, time } from "../../src/ui/lib/dates.ts"

const on = (year: number, month: number, day: number, hour = 9, minute = 5) =>
  new Date(year, month - 1, day, hour, minute).toISOString()

const { dayName, onDay, shortDay, when, dayAndTime } = datesSeenOn(new Date(2026, 5, 17))

describe("dates seen on Wednesday 17 June 2026", () => {
  test("the days around it have names", () => {
    expect([16, 17, 18].map((day) => dayName(on(2026, 6, day)))).toEqual(["Yesterday", "Today", "Tomorrow"])
    expect([16, 17, 18].map((day) => onDay(on(2026, 6, day)))).toEqual(["yesterday", "today", "tomorrow"])
  })

  test("other days say their date, and the year when it's far off in another one", () => {
    expect(dayName(on(2026, 6, 15))).toBe("Monday 15 June")
    expect(dayName(on(2026, 6, 19))).toBe("Friday 19 June")
    expect(dayName(on(2026, 1, 2))).toBe("Friday 2 January")
    expect(dayName(on(2025, 12, 31))).toBe("31 December 2025")
    expect(onDay(on(2026, 6, 19))).toBe("on 19 June")
    expect(onDay(on(2025, 12, 31))).toBe("on 31 December 2025")
  })

  test("a list shows the time today, then the weekday, then the date", () => {
    expect(shortDay(on(2026, 6, 17, 7, 30))).toBe("07:30")
    expect(shortDay(on(2026, 6, 16))).toBe("Yesterday")
    expect(shortDay(on(2026, 6, 11))).toBe("Thursday")
    expect(shortDay(on(2026, 6, 10))).toBe("10 Jun")
    expect(shortDay(on(2026, 6, 18))).toBe("18 Jun")
    expect(shortDay(on(2025, 6, 18))).toBe("18 Jun 2025")
  })

  test("something to come says when", () => {
    expect(when(on(2026, 6, 17, 18, 0))).toBe("at 18:00")
    expect(when(on(2026, 6, 18, 8, 0))).toBe("tomorrow at 08:00")
    expect(when(on(2026, 6, 19, 8, 0))).toBe("Friday at 08:00")
    expect(when(on(2026, 6, 23, 8, 0))).toBe("Tuesday at 08:00")
    expect(when(on(2026, 6, 24, 8, 0))).toBe("on 24 June")
    expect(when(on(2026, 6, 16, 8, 0))).toBe("yesterday")
    expect(when(on(2026, 6, 15, 8, 0))).toBe("on 15 June")
  })

  test("a day and its time", () => {
    expect(dayAndTime(on(2026, 6, 16, 21, 4))).toBe("Yesterday, 21:04")
    expect(time(on(2026, 6, 16, 0, 0))).toBe("00:00")
  })
})

test("close to a new year, the year isn't needed yet", () => {
  const { dayName: seen } = datesSeenOn(new Date(2026, 0, 10))
  expect(seen(on(2025, 12, 30))).toBe("Tuesday 30 December")
  expect(seen(on(2025, 11, 12))).toBe("Wednesday 12 November")
  expect(seen(on(2025, 11, 11))).toBe("11 November 2025")
})

test("reminders are listed soonest first, whatever their time zone", () => {
  const reminders = [
    { note: "late", at: "2026-06-18T09:00:00Z" },
    { note: "soon", at: "2026-06-18T10:00:00+05:00" },
  ] as ReminderView[]
  expect(bySoonest(reminders).map(({ note }) => note)).toEqual(["soon", "late"])
})
