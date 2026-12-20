import { describe, expect, test } from "bun:test"
import type { ProjectChangeView } from "../../src/ui/data/types.ts"
import { project, reminder, thread } from "./made-up.ts"
import { useShore } from "./shore.ts"

useShore()

const projects = () => import("../../src/ui/data/projects.ts")

describe("projects", () => {
  test("the one that was busy last comes first, with its threads and reminders", async () => {
    const { projectLines } = await projects()
    const lines = projectLines({
      projects: [
        project("quiet", { created_at: "2026-11-03" }),
        project("garden", { created_at: "2026-11-01" }),
        project("new", { created_at: "2026-12-03" }),
        project("gone", { created_at: "2026-12-09", archived: "2026-12-10" }),
      ],
      threads: [
        thread("beans", { project: "garden", last_active: "2026-11-05" }),
        thread("peas", { project: "garden", last_active: "2026-11-04" }),
        thread("wake", { project: "garden", last_active: "2026-12-01", quiet: true }),
        thread("loose", { last_active: "2026-12-04" }),
      ],
      reminders: [reminder(1, { project: "garden" }), reminder(2), reminder(3, { project: "quiet" })],
    })
    expect(
      lines.map((line) => [
        line.project.id,
        line.threads.map(({ id }) => id),
        line.reminders.map(({ id }) => id),
        line.last,
      ]),
    ).toEqual([
      ["new", [], [], undefined],
      ["garden", ["beans", "peas"], [1], "2026-12-01"],
      ["quiet", [], [3], undefined],
    ])
  })

  test("a thread nobody has written in doesn't count", async () => {
    const { projectLines } = await projects()
    const [line] = projectLines({
      projects: [project("garden")],
      threads: [thread("beans", { project: "garden" })],
      reminders: [],
    })
    expect([line?.threads.length, line?.last]).toEqual([1, undefined])
  })

  test("what was done to it is told in words", async () => {
    const { changeWords } = await projects()
    const told = (change: Partial<ProjectChangeView>) => changeWords({ at: "", by: "user", ...change }, "Ada")
    expect(changeWords({ at: "", by: "character", made: true }, "Ada")).toBe("Ada made the project")
    expect(
      [
        { renamed: "Garden" },
        { instructions: "set" as const },
        { instructions: "changed" as const },
        { instructions: "cleared" as const },
        { archived: true },
        { archived: false },
        { folder: "Home" },
        { folder: "" },
        { model: "anthropic:claude-opus-4-8" },
        { model: "" },
        { effort: "high" },
        { effort: "" },
      ].map(told),
    ).toEqual([
      "You renamed it to “Garden”",
      "You added instructions",
      "You changed the instructions",
      "You removed the instructions",
      "You archived it",
      "You brought it back",
      "You moved it to Home",
      "You took it out of its folder",
      "You set the model to claude-opus-4-8",
      "You went back to the usual model",
      "You set the effort to high",
      "You went back to the usual effort",
    ])
    expect(
      [
        { added: ["a.md"] },
        { added: ["a.md", "b.md"], removed: ["c.md"] },
        { added: ["a.md"], removed: ["c.md"] },
        { removed: ["c.md"] },
        { added: [], removed: [] },
        {},
      ].map(told),
    ).toEqual([
      "You added a.md",
      "You added a.md and b.md and removed c.md",
      "You added a.md and removed c.md",
      "You removed c.md",
      "You reordered the files",
      "You reordered the files",
    ])
  })
})
