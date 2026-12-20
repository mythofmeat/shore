import { beforeEach, describe, expect, test } from "bun:test"
import { freshCopy, keptSettings, useShore } from "./shore.ts"

const page = useShore()

const STARTING = {
  theme: "default",
  textSize: "default",
  messageFont: "serif",
  enterSends: true,
  vim: false,
  streams: true,
  shortcuts: "",
  byProject: false,
  waitingFolded: false,
  recentFolded: false,
  pinnedCharacters: [],
  pinnedProjects: {},
  foldedProjects: {},
  showTimes: true,
  showThinking: true,
  showTools: true,
  showPictures: true,
  showModel: false,
  showNotes: true,
  showUsage: "off",
  budget: "auto",
  sidebarOpen: true,
  sidebarWidth: "",
  deviceAddress: "",
}

beforeEach(() => {
  keptSettings.values = {}
})

const opened = async (given: Record<string, string> = {}) => {
  const stored = new Map(Object.entries(given))
  page.swap(globalThis, "localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  })
  const copy = await freshCopy<typeof import("../../src/ui/data/preferences.ts")>("../../src/ui/data/preferences.ts")
  return { ...copy, stored, now: () => copy.usePreferences.getState() }
}

describe("settings", () => {
  test("start out sensibly", async () => {
    expect((await opened()).now()).toEqual(STARTING as never)
  })

  test("are the ones kept by v3", async () => {
    const { now } = await opened({
      "shore.theme": "fog",
      "shore.font-size": "larger",
      "shore.enter-sends": "false",
      "shore.vim-mode": "true",
      "shore.key-bindings": '{"pin":["F4"]}',
      "shore.view.v1.timestamps": "off",
      "shore.view.v1.metadata": "on",
      "shore.view.v1.usage": "warn",
      "shore.view.v1.budget": "pace",
      "shore.characters.pinned": '["ada","bo"]',
      "shore.projects.pinned": '{"ada":["garden"]}',
    })
    expect(now()).toEqual({
      ...STARTING,
      theme: "fog",
      textSize: "larger",
      enterSends: false,
      vim: true,
      shortcuts: '{"pin":["F4"]}',
      showTimes: false,
      showModel: true,
      showUsage: "warn",
      budget: "pace",
      pinnedCharacters: ["ada", "bo"],
      pinnedProjects: { ada: ["garden"] },
    } as never)
  })

  test("that make no sense count as not chosen", async () => {
    const { now } = await opened({
      "shore.theme": "purple",
      "shore.characters.pinned": "{",
      "shore.projects.pinned": "null",
      "shore.projects.collapsed": '{"ada":["garden",1],"bo":"all"}',
    })
    expect(now()).toEqual({ ...STARTING, foldedProjects: { ada: ["garden"], bo: [] } } as never)
  })

  test("are kept the way v3 reads them", async () => {
    const { now, setPreference, stored } = await opened()
    setPreference("theme", "light")
    setPreference("vim", true)
    setPreference("showTools", false)
    setPreference("showModel", true)
    setPreference("budget", "Daily")
    setPreference("pinnedCharacters", ["ada"])
    expect(now()).toMatchObject({ theme: "light", vim: true, showTools: false, showModel: true, budget: "Daily" })
    expect(
      ["theme", "vim-mode", "view.v1.tools", "view.v1.metadata", "view.v1.budget", "characters.pinned"].map((name) =>
        stored.get(`shore.${name}`),
      ),
    ).toEqual(["light", "true", "off", "on", "Daily", '["ada"]'])
  })

  test("that are lists are added to and taken from", async () => {
    const { now, toggleNamed, togglePinnedCharacter } = await opened({ "shore.projects.pinned": '{"bo":["house"]}' })
    toggleNamed("pinnedProjects", "ada", "garden")
    toggleNamed("pinnedProjects", "ada", "home")
    expect(now().pinnedProjects).toEqual({ ada: ["garden", "home"], bo: ["house"] })
    toggleNamed("pinnedProjects", "ada", "garden")
    expect(now().pinnedProjects).toEqual({ ada: ["home"], bo: ["house"] })
    togglePinnedCharacter("ada")
    togglePinnedCharacter("bo")
    togglePinnedCharacter("ada")
    expect(now().pinnedCharacters).toEqual(["bo"])
  })
})

describe("settings kept by Shore", () => {
  test("come back with the connection, and whenever the window is looked at again", async () => {
    const { now } = await opened()
    keptSettings.values = { "shore.theme": "fog" }
    await page.lose()
    await page.comeBack()
    expect(now().theme).toBe("fog")

    keptSettings.values = { "shore.theme": "light" }
    await page.open()
    expect(now().theme).toBe("fog")
    await page.acting(() => dispatchEvent(new Event("focus")))
    expect(now().theme).toBe("light")
  })

  test("are changed there too", async () => {
    const { setPreference } = await opened()
    await page.acting(() => setPreference("theme", "fog"))
    expect(keptSettings.values).toEqual({ "shore.theme": "fog" })
  })

  test("wait quietly while Shore can't be reached", async () => {
    const { now } = await opened()
    page.swap(globalThis, "fetch", () => Promise.reject(new Error("Offline")))
    await page.acting(() => dispatchEvent(new Event("focus")))
    expect([now().theme, page.error()]).toEqual(["default", ""])
  })

  test("changed in another window show here at once", async () => {
    const { now, stored } = await opened()
    stored.set("shore.theme", "light")
    dispatchEvent(new Event("storage"))
    expect(now().theme).toBe("light")
  })
})
