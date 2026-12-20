import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  createCharacter,
  createProject,
  createThread,
  dialog,
  goTo,
  groupNames,
  menuFor,
  notice,
  replies,
  send,
  settled,
  signIn,
  threadIn,
  threads,
  title,
  watchPage,
} from "./helpers.ts"

const selected = (page: Page) => page.getByRole("article").and(page.locator(":focus"))

test("closing a menu, a dialog or an edit leaves the keys where they were, so typing goes on", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "First")
  const opened = [
    ["ControlOrMeta+k", dialog(page, "Search")],
    ["Alt+m", dialog(page, "Model")],
    ["F2", dialog(page, "Rename thread")],
    ["ControlOrMeta+Shift+k", page.getByRole("menu")],
  ] as const
  for (const [keys, popup] of opened) {
    await page.keyboard.press(keys)
    await expect(popup).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(popup).toBeHidden()
    await expect(box(page), keys).toBeFocused()
  }
  await page.getByRole("button", { name: "Thread options" }).click()
  await page.getByRole("menuitem", { name: "Rename…" }).click()
  await expect(dialog(page, "Rename thread")).toBeVisible()
  await page.getByRole("textbox", { name: /^Message /, includeHidden: true }).focus()
  await dialog(page, "Rename thread").getByRole("button", { name: "Cancel" }).dispatchEvent("click")
  await expect(dialog(page, "Rename thread")).toBeHidden()
  await expect(box(page), "already typing again while the dialog closes").toBeFocused()
  await page.keyboard.press("ControlOrMeta+k")
  await expect(dialog(page, "Search")).toBeVisible()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Alt+m")
  await expect(dialog(page, "Search")).toBeHidden()
  await expect(dialog(page, "Model").getByPlaceholder("Search models"), "while the last one fades out").toBeFocused()
  await page.keyboard.press("Escape")
  await expect(box(page)).toBeFocused()
  await page.keyboard.press("Alt+e")
  const level = dialog(page, "Model").getByRole("button", { name: "Low", exact: true })
  await expect(dialog(page, "Model").getByRole("button", { name: "Adaptive", exact: true })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(level).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(level).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  await expect(box(page)).toBeFocused()
  await page.keyboard.press("Alt+e")
  await expect(level, "it opens on the one chosen").toBeFocused()
  await page.keyboard.press("Escape")
  await expect(box(page)).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(page.getByRole("textbox", { name: "Edit message" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("textbox", { name: "Edit message" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(box(page)).toBeFocused()
  await page.keyboard.type("Second")
  await expect(box(page)).toHaveValue("Second")
  await title(page).click()
  await expect(box(page)).not.toBeFocused()
  await page.keyboard.type("s and thirds")
  await expect(box(page), "a letter typed elsewhere isn't lost").toHaveValue("Seconds and thirds")
  await check()
})

test("a message is selected, quoted, edited and deleted from the keyboard", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "heron")
  for (const text of ["One", "Two", "Three"]) await send(page, text)
  await page.keyboard.press("Escape")
  await expect(selected(page)).toContainText("Three")
  await expect(selected(page)).toHaveAccessibleName("heron")
  for (let step = 0; step < 4; step += 1) await page.keyboard.press("k")
  await expect(selected(page)).toContainText("One")
  await page.setViewportSize({ width: 1440, height: 980 })
  await settled(page)
  await expect(selected(page), "the view stays with it when something changes size").toBeInViewport({ ratio: 1 })
  await page.keyboard.press("j")
  await expect(selected(page)).toHaveAccessibleName("You")
  await expect(selected(page)).toContainText("Two")
  await page.keyboard.press("e")
  const edit = page.getByRole("textbox", { name: "Edit message" })
  await expect(edit).toBeFocused()
  await edit.fill("Two and a half")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(edit).toHaveCount(0)
  await expect(selected(page)).toContainText("Two and a half")
  await page.keyboard.press("Delete")
  const asked = dialog(page, "Delete this message?")
  await expect(asked.getByRole("button", { name: "Delete", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(asked).toBeHidden()
  await expect(page.getByRole("article").filter({ hasText: "Two and a half" })).toHaveCount(0)
  await expect(selected(page), "the next one is selected in its place").toContainText("Answer 2")
  await page.keyboard.press("q")
  await expect(box(page)).toBeFocused()
  await expect(box(page)).toHaveValue(/^> Answer 2: Two/)
  await check()
})

test("the sidebar is gone through with the arrows, and a row keeps the focus as its thread is pinned and archived", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "finch")
  for (const name of ["seeds", "nests"]) await createThread(page, name)
  await page.keyboard.press("Alt+t")
  await expect(threadIn(page, "nests")).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(threadIn(page, "seeds")).toBeFocused()
  await page.keyboard.press("Alt+p")
  await expect(groupNames(page)).toHaveText(["Pinned", "Recent"])
  await expect(threadIn(page, "seeds"), "it moved up the list").toBeFocused()
  await page.keyboard.press("Shift+F10")
  await expect(menuFor(page, "seeds")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(threadIn(page, "seeds")).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(title(page)).toHaveText("seeds")
  await expect(box(page)).toBeFocused()

  await page.keyboard.press("Alt+t")
  await expect(threadIn(page, "seeds"), "the open thread's row").toBeFocused()
  const recent = threads(page).getByRole("button", { name: /^Recent/ })
  await page.keyboard.press("ArrowDown")
  await expect(recent).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(recent).toHaveAttribute("aria-expanded", "false")
  await page.keyboard.press("ArrowRight")
  await expect(recent).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("ArrowDown")
  await expect(threadIn(page, "nests")).toBeFocused()
  await page.keyboard.press("Alt+a")
  const asked = dialog(page, "Archive “nests”?")
  await expect(asked.getByRole("button", { name: "Archive", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(asked).toBeHidden()
  await expect(threadIn(page, "nests")).toHaveCount(0)
  await expect(threads(page).locator(":focus"), "the keys stay in the sidebar").toHaveCount(1)
  await check()
})

test("pages and settings are reached, gone through and left without the mouse", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "plover")
  const settings = page.getByRole("navigation", { name: "Settings" })
  await page.keyboard.press("ControlOrMeta+,")
  await expect(title(page)).toHaveText("Characters")
  await page.keyboard.press("Alt+t")
  await expect(settings.getByRole("link", { name: "Characters", exact: true })).toBeFocused()
  for (const key of ["ArrowDown", "ArrowDown", "Enter"]) await page.keyboard.press(key)
  await expect(title(page)).toHaveText("Appearance")
  await page.keyboard.press("Escape")
  await expect(title(page)).toHaveText("main")
  await expect(box(page)).toBeFocused()

  const toThread = async (key: string, name: string) => {
    await page.keyboard.press(key)
    await expect(title(page)).toHaveText(name)
    await expect(box(page)).toBeFocused()
  }
  await goTo(page, "Projects")
  await toThread("Alt+ArrowDown", "main")
  await createThread(page, "Tide pools")
  for (const [key, name] of [
    ["Alt+ArrowDown", "main"],
    ["Alt+ArrowUp", "Tide pools"],
  ] as const) {
    await page.keyboard.press("ControlOrMeta+,")
    await expect(title(page)).toHaveText("Characters")
    await toThread(key, name)
  }
  await createProject(page, "Saltmarsh")
  await page.keyboard.press("Escape")
  await expect(title(page)).toHaveText("Tide pools")
  await page.keyboard.press("F1")
  await expect(title(page)).toHaveText("Keyboard")
  await check()
})

test("a shortcut can be changed, and the old keys stop working", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "dunlin")
  await page.keyboard.press("F1")
  await expect(title(page)).toHaveText("Keyboard")
  const keys = page.getByRole("button", { name: "Change the keys for New thread:" })
  await keys.click()
  await page.keyboard.press("Alt+y")
  await expect(keys).toHaveAccessibleName(/Alt.*Y$/)
  await page.reload()
  await expect(keys, "they're kept").toHaveAccessibleName(/Alt.*Y$/)
  await page.keyboard.press("Alt+y")
  await expect(title(page)).toHaveText("New thread")

  await page.keyboard.press("F1")
  await page.getByRole("button", { name: "Change the keys for Settings:" }).click()
  await page.keyboard.press("Control+k")
  await expect(notice(page, /K was taken from Search\.$/)).toBeVisible()
  await page.getByRole("button", { name: "Back to the usual keys for Search", exact: true }).click()
  await expect(notice(page, /K was taken from Settings\.$/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Change the keys for Settings:" })).toHaveAccessibleName(/None$/)
  await check()
})

test("a shortcut that opens a menu shows it, or says why it can't", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "heron")
  await createThread(page, "tide")
  const characters = page.getByRole("menuitem", { name: "Manage characters" })
  const models = page.getByRole("dialog", { name: "Model" })
  await page.getByRole("button", { name: "Hide the sidebar" }).click()
  await expect(threads(page)).not.toBeInViewport()
  await page.keyboard.press("ControlOrMeta+Shift+k")
  await expect(characters).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole("button", { name: "Hide the sidebar" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(characters).toHaveCount(0)

  await page.keyboard.press("F1")
  await expect(title(page)).toHaveText("Keyboard")
  await page.keyboard.press("ControlOrMeta+Shift+k")
  await expect(notice(page, "Leave settings to switch character.")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(title(page)).toHaveText("tide")
  await expect(characters).toHaveCount(0)

  await page.keyboard.press("Alt+a")
  await dialog(page, "Archive “tide”?").getByRole("button", { name: "Archive", exact: true }).click()
  await goTo(page, "Archived")
  await page.getByRole("link", { name: /^tide/ }).click()
  await expect(title(page)).toHaveText("tide")
  await page.keyboard.press("Alt+m")
  await expect(notice(page, "This thread is archived.")).toBeVisible()
  await threadIn(page, "main").click()
  await expect(box(page)).toBeVisible()
  await expect(models).toHaveCount(0)
  await page.keyboard.press("Alt+m")
  await expect(models).toBeVisible()
  await check()
})

test("answering again is about the thread that's open, not the one focused in the sidebar", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "heron")
  await send(page, "One")
  await createThread(page, "tide")
  await goTo(page, "Projects")
  await threadIn(page, "main").focus()
  await page.keyboard.press("Alt+r")
  await expect(notice(page, "Open a thread first.")).toBeVisible()
  await threadIn(page, "main").click()
  await expect(replies(page, "heron")).toHaveCount(1)
  await expect(replies(page, "heron")).not.toContainText("2 of 2")
  await threadIn(page, "tide").focus()
  await page.keyboard.press("Alt+r")
  await expect(replies(page, "heron")).toContainText("2 of 2")
  await expect(title(page)).toHaveText("main")
  await check()
})
