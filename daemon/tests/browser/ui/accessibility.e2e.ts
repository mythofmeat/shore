import AxeBuilder from "@axe-core/playwright"
import type { Page } from "@playwright/test"
import { THEME_STORAGE_KEY } from "../../../src/browser/theme.ts"
import { expect, test } from "../fixtures.ts"
import {
  box,
  choose,
  createCharacter,
  createProject,
  dialog,
  goTo,
  groupByProject,
  openSettings,
  PASSWORD,
  row,
  send,
  settled,
  signIn,
  threadIn,
  threadMenu,
  title,
} from "./helpers.ts"

const WCAG_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

function checks(page: Page) {
  const found: Record<string, string[]> = {}
  return {
    found,
    check: async (where: string) => {
      await settled(page)
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze()
      const seen = violations.flatMap(({ id, help, nodes }) => nodes.map(({ html }) => `${id} (${help}): ${html}`))
      if (seen.length > 0) found[where] = seen
    },
  }
}

const inTheme = (page: Page, theme: string) =>
  page.addInitScript(([key, value]) => localStorage.setItem(key, value), [THEME_STORAGE_KEY, theme] as const)

test.use({ wakeSeed: true })

for (const theme of ["default", "light", "fog"]) {
  test(`signing in and the chat meet WCAG 2.2 AA as axe checks it, in the ${theme} theme`, async ({ page }) => {
    await inTheme(page, theme)
    const { found, check } = checks(page)
    await page.goto("/v4")
    await expect(page.getByRole("heading", { name: "Sign in to Shore" })).toBeVisible()
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme)
    await check("signing in")
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await page.getByRole("button", { name: /^New character/ }).click()
    await expect(dialog(page, "New character")).toBeVisible()
    await check("a new character")
    await page.keyboard.press("Escape")
    await check("no character yet")
    await createCharacter(page, "wren")
    await send(page, "hello there")
    await (await threadMenu(page, "main")).getByRole("menuitem", { name: "Mark as waiting" }).click()
    await box(page).hover()
    await check("a chat")
    await page.keyboard.press("ControlOrMeta+k")
    await expect(dialog(page, "Search")).toBeVisible()
    await check("the search")
    await page.getByPlaceholder("Search threads, settings, actions").fill("thread")
    await check("the search, with results")
    await page.keyboard.press("Escape")
    await page.keyboard.press("Alt+m")
    await expect(dialog(page, "Model")).toBeVisible()
    await check("choosing a model")
    await page.keyboard.press("Escape")
    await expect(box(page)).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("article").last()).toBeFocused()
    await check("a selected message")
    await page.keyboard.press("e")
    await expect(page.getByRole("textbox", { name: "Edit message" })).toBeVisible()
    await check("editing a message")
    await page.getByRole("button", { name: "Cancel" }).click()
    await threadIn(page, "main").click({ button: "right" })
    await check("a thread's menu")
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Thread options" }).click()
    await page.getByRole("menuitem", { name: "Sum up…" }).click()
    const asked = dialog(page, "Sum up this thread")
    await expect(asked).toBeVisible()
    await check("summing up")
    await asked.getByLabel(/^Turns to keep/).fill("0")
    await asked.getByRole("button", { name: "Sum it up", exact: true }).click()
    await expect(page.getByRole("button", { name: "Carries on from a summary" })).toBeVisible()
    await check("a thread that was summed up")
    await page.getByRole("link", { name: "New thread", exact: true }).click()
    await expect(title(page)).toHaveText("New thread")
    await check("a new thread")
    expect(found).toEqual({})
  })

  test(`projects, wakes and the archive meet WCAG 2.2 AA as axe checks it, in the ${theme} theme`, async ({ page }) => {
    await inTheme(page, theme)
    const { found, check } = checks(page)
    await signIn(page)
    await createCharacter(page, "willow")
    await goTo(page, "Projects")
    await check("Projects")
    await row(page, "Garden").getByRole("link").click()
    await expect(title(page)).toHaveText("Garden")
    await check("a project")
    await page.getByRole("button", { name: "Select threads" }).click()
    await page.getByRole("checkbox", { name: "Slugs" }).click()
    await check("a project with a thread ticked")
    await page.getByRole("button", { name: "Options for Garden" }).click()
    await check("a project's menu")
    await choose(page, page.getByRole("menu"), "Edit…")
    await expect(dialog(page, "Edit project")).toBeVisible()
    await check("editing a project")
    await page.keyboard.press("Escape")
    for (const name of ["Activity", "Hidden", "Archived"] as const) {
      await goTo(page, name)
      await check(name)
    }
    await goTo(page, "Projects")
    await groupByProject(page)
    await check("the sidebar by project")
    await page.setViewportSize({ width: 390, height: 844 })
    await check("a phone")
    await page.getByRole("button", { name: "Show the sidebar" }).click()
    await check("a phone's sidebar")
    expect(found).toEqual({})
  })

  test(`every settings page meets WCAG 2.2 AA as axe checks it, in the ${theme} theme`, async ({ page }) => {
    await inTheme(page, theme)
    const { found, check } = checks(page)
    await signIn(page)
    await createCharacter(page, "wren")
    await send(page, "hello there")
    await createProject(page, "Pond")
    await openSettings(page, "Appearance")
    const links = page.getByRole("navigation", { name: "Settings" }).getByRole("link")
    const open = async (name: string) => {
      await links.filter({ hasText: new RegExp(`^${name}$`) }).click()
      await expect(title(page)).toHaveText(name)
    }
    const pages = (await links.allTextContents()).filter((text) => text !== "Settings")
    expect(pages.length).toBeGreaterThan(8)
    for (const name of pages) {
      await open(name)
      await check(name)
    }
    for (const [list, name] of [
      ["Characters", "wren"],
      ["Providers", "Anthropic"],
      ["Models", "fast-fixture"],
    ] as const) {
      await open(list)
      await row(page, name).first().getByRole("link").click()
      await expect(title(page)).not.toHaveText(list)
      await check(`${list}: ${name}`)
    }
    expect(found).toEqual({})
  })
}
