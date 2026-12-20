import { expect, test } from "bun:test"
import { latestCharacter } from "../../src/ui/data/threads.ts"
import { thread } from "./made-up.ts"

test("the character somebody talked with last comes first", () => {
  const characters = [{ name: "ada" }, { name: "bo" }, { name: "cy" }]
  const bo = {
    character: "bo",
    threads: [thread("new", { last_active: "2026-12-02" }), thread("old", { last_active: "2026-11-02" })],
  }
  const threads = [thread("story", { last_active: "2026-12-01" }), thread("before", { last_active: "2026-11-20" })]
  const live = { characters, character: "ada", threads, allThreads: [bo] }
  expect(latestCharacter(live)).toBe("bo")
  expect(latestCharacter({ ...live, allThreads: [] })).toBe("ada")
  expect(latestCharacter({ ...live, characters: [] })).toBeUndefined()
})
