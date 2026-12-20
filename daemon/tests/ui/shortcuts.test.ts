import { beforeEach, describe, expect, test } from "bun:test"
import type { KeyInput } from "../../src/ui/data/shortcuts.ts"
import { useShore } from "./shore.ts"

const page = useShore()

const shortcuts = () => import("../../src/ui/data/shortcuts.ts")

const pressed = (key: string, held: Partial<KeyInput> = {}): KeyInput => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...held,
})

beforeEach(async () => {
  const { resetShortcuts } = await shortcuts()
  await page.acting(resetShortcuts)
})

const places = async (enterSends: boolean, vim: boolean) => {
  const { shortcutPlaces, useBindings } = await shortcuts()
  const { result } = await page.hook(useBindings)
  return shortcutPlaces(result.current, enterSends, vim)
}

describe("the list of shortcuts", () => {
  test("has every place, and each shortcut once where it works", async () => {
    const list = await places(true, false)
    expect(list.map(({ place, shortcuts: own }) => [place, own.length])).toEqual([
      ["Anywhere", 19],
      ["Message box", 6],
      ["A selected message", 12],
      ["Sidebar, lists and menus", 4],
    ])
    expect(list[0]?.shortcuts[0]).toEqual({ id: "palette", name: "Search", keys: ["Mod+K"] })
    expect(list[2]?.shortcuts.at(-1)).toEqual({ name: "Back to the message box", keys: ["Escape"] })
    expect(list.flatMap(({ shortcuts: own }) => own).every(({ name, keys }) => name !== "" && keys.length > 0)).toBe(
      true,
    )
  })

  test("says how to send, and when the keys of the message box work", async () => {
    const box = async (enterSends: boolean, vim: boolean) => {
      const { note, shortcuts: own = [] } = (await places(enterSends, vim))[1] ?? {}
      return [note?.endsWith("in insert mode."), ...own.slice(0, 3).map(({ name, keys }) => [name, ...keys])]
    }
    const editing = ["Edit your last message", "ArrowUp"]
    expect(await box(true, false)).toEqual([false, ["Send", "Enter"], ["Start a new line", "Shift+Enter"], editing])
    expect(await box(false, true)).toEqual([true, ["Send", "Mod+Enter"], ["Start a new line", "Enter"], editing])
  })
})

describe("shortcuts", () => {
  test("are named and written out for this computer", async () => {
    const { chordWords, SEND_WITHOUT_ENTER, shortcutName, useKeys } = await shortcuts()
    expect([chordWords("Mod+Shift+ArrowUp"), SEND_WITHOUT_ENTER]).toEqual(["Ctrl Shift ↑", "Ctrl Enter"])
    expect(shortcutName("pin")).toBe("Pin or unpin the thread")
    const { result } = await page.hook(() => [useKeys("pin"), useKeys("help"), useKeys(undefined)])
    expect(result.current).toEqual(["Alt P", "F1", undefined])
  })

  test("can be changed, which takes the keys from what had them", async () => {
    const { bindKeys, isChanged, resetKeys, useKeys } = await shortcuts()
    const { result } = await page.hook(() => [useKeys("pin"), useKeys("archive")])
    await page.acting(() => expect(bindKeys("pin", ["Alt+A"])).toEqual(["archive"]))
    expect(result.current).toEqual(["Alt A", undefined])
    expect([isChanged("pin", ["Alt+A"]), isChanged("pin", ["Alt+P"]), isChanged("help", ["F1"])]).toEqual([
      true,
      false,
      true,
    ])
    await page.acting(() => expect(resetKeys("archive")).toEqual({ keys: ["Alt+A"], from: ["pin"] }))
    expect(result.current).toEqual([undefined, "Alt A"])
  })

  test("can't take keys that are needed for something else", async () => {
    const { refusalOf } = await shortcuts()
    expect([
      refusalOf("pin", "Mod+Enter"),
      refusalOf("edit-last", "a"),
      refusalOf("like-message", "Escape"),
      refusalOf("pin", "Alt+X"),
    ]).toEqual([
      "Enter is for sending and for pressing buttons.",
      "a is for writing in the box.",
      "Esc already goes back to the message box.",
      undefined,
    ])
  })

  test("do what they're set to, each where it works", async () => {
    const { bindKeys, pressedAnywhere, pressedInBox, pressedOnMessage, steppedMessage } = await shortcuts()
    const answers = () => [
      pressedAnywhere(pressed("p", { altKey: true }), true),
      pressedAnywhere(pressed("?"), true),
      pressedAnywhere(pressed("?"), false),
      pressedInBox(pressed("ArrowUp")),
      pressedOnMessage(pressed("l")),
      steppedMessage(pressed("k"), true),
      steppedMessage(pressed("k"), false),
    ]
    expect(answers()).toEqual(["pin", undefined, "help", "edit-last", "like-message", -1, undefined])
    await page.acting(() => {
      bindKeys("pin", ["F4"])
      bindKeys("help", ["F1"])
      bindKeys("edit-last", ["Alt+Z"])
      bindKeys("like-message", ["Y"])
      bindKeys("previous-message", ["U"])
    })
    expect(answers()).toEqual(Array.from({ length: 7 }, () => undefined))
  })
})
