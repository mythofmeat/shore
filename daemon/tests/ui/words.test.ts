import { describe, expect, test } from "bun:test"
import { found } from "../../src/ui/data/search.ts"
import { pageNamed, settingsPageIds, settingsPages } from "../../src/ui/data/settings-pages.ts"
import { compact, dollars } from "../../src/ui/data/spending.ts"
import {
  ended,
  everyWords,
  fileSize,
  firstLine,
  lines,
  listed,
  many,
  matching,
  messageOf,
  sentence,
} from "../../src/ui/data/words.ts"

describe("words", () => {
  test("how often a reminder repeats", () => {
    expect(["1m", "1h", "1d", "1w"].map(everyWords)).toEqual(["every minute", "hourly", "daily", "weekly"])
    expect(["5m", "12h", "2d", "3w"].map(everyWords)).toEqual([
      "every 5 minutes",
      "every 12 hours",
      "every 2 days",
      "every 3 weeks",
    ])
    expect(everyWords("0 9 * * 1")).toBe("every 0 9 * * 1")
  })

  test("counted things", () => {
    expect([many(0, "thread"), many(1, "thread"), many(2, "thread"), many(2, "reply", "replies")]).toEqual([
      "0 threads",
      "1 thread",
      "2 threads",
      "2 replies",
    ])
  })

  test("file sizes", () => {
    const megabyte = 1024 * 1024
    expect([0, 1, 1023, 1024, 1290, megabyte - 1, megabyte, 2.56 * megabyte, 1024 * megabyte].map(fileSize)).toEqual([
      "0 bytes",
      "1 byte",
      "1023 bytes",
      "1 KB",
      "1.3 KB",
      "1024 KB",
      "1 MB",
      "2.6 MB",
      "1024 MB",
    ])
  })

  test("lists and sentences", () => {
    expect(listed(["a", "b", "c"])).toBe("a, b, and c")
    expect([sentence("hello there"), sentence("")]).toEqual(["Hello there", ""])
    expect(["No", "No.", "Why?", "Stop!", "Wait…"].map(ended)).toEqual(["No.", "No.", "Why?", "Stop!", "Wait…"])
  })

  test("the first line, and every line that says something", () => {
    expect([firstLine("\n  one \n two"), firstLine("")]).toEqual(["one ", ""])
    expect(lines(" a \n\n  \nb")).toEqual(["a", "b"])
  })

  test("filtering ignores case and the space around", () => {
    const matches = matching("  Wi ")
    expect([matches("willow"), matches("Orla", "with"), matches("Orla", undefined), matches()]).toEqual([
      true,
      true,
      false,
      false,
    ])
  })

  test("whatever was thrown says something", () => {
    expect([messageOf(new Error("No.")), messageOf("plain"), messageOf(undefined)]).toEqual([
      "No.",
      "plain",
      "undefined",
    ])
  })
})

describe("spending", () => {
  test("dollars show cents, and more of them when there's less than one", () => {
    expect([0, 0.00423, -0.0042, 0.01, 1.005, 1234.5].map(dollars)).toEqual([
      "$0.00",
      "$0.0042",
      "-$0.0042",
      "$0.01",
      "$1.01",
      "$1,234.50",
    ])
  })

  test("big numbers are short", () => {
    expect([950, 1250, 12_340_000].map(compact)).toEqual(["950", "1.3K", "12.3M"])
  })
})

describe("finding", () => {
  const items = [
    { name: "Appearance", words: "theme dark" },
    { name: "Answer again", yields: true },
    { name: "Garden plans" },
  ]

  test("everything is there until something is typed", () => {
    expect(found(items, "")).toHaveLength(3)
  })

  test("names and their other words are searched", () => {
    expect(found(items, "dark").map(({ name }) => name)).toEqual(["Appearance"])
    expect(found(items, "garden").map(({ name }) => name)).toEqual(["Garden plans"])
    expect(found(items, "zebra")).toEqual([])
  })

  test("something that gives way comes last", () => {
    const names = [{ name: "Again", yields: true }, { name: "Again and more" }]
    expect(found(names, "again").map(({ name }) => name)).toEqual(["Again and more", "Again"])
  })
})

describe("settings pages", () => {
  test("an address names one, and anything else leads to the first", () => {
    expect(pageNamed("usage")).toBe("usage")
    expect([pageNamed("nothing"), settingsPageIds[0]]).toEqual(["characters", "characters"])
  })

  test("each has a name of its own", () => {
    const names = settingsPageIds.map((id) => settingsPages[id].name)
    expect(new Set(names).size).toBe(11)
  })
})
