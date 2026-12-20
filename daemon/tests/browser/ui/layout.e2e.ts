import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  choose,
  createCharacter,
  createProject,
  dialog,
  menuFor,
  openSettings,
  replies,
  send,
  sendButton,
  settled,
  signIn,
  startThreadIn,
  threadIn,
  threads,
  title,
  watchPage,
} from "./helpers.ts"

const LONG = "Saltmarshlandschaftsvermessungsinstrumente"
const SENTENCE = `${LONG} and everything else that was ever said about the lighthouse, its keeper and the long road north`
const NAME = "wilhelmina-of-the-very-long-salt-marshes"
const PROJECT = `${LONG} and the long road`
const MESSAGE = [
  SENTENCE,
  `\`${"x".repeat(160)}\``,
  "```",
  "y".repeat(200),
  "```",
  `| ${Array.from({ length: 9 }, (_, column) => `${LONG}${column}`).join(" | ")} |`,
  `| ${Array.from({ length: 9 }, () => "---").join(" | ")} |`,
  `| ${Array.from({ length: 9 }, () => "tide").join(" | ")} |`,
  "",
  `https://example.org/${"z".repeat(180)}`,
].join("\n")

const spills = (page: Page) =>
  page.evaluate(() => {
    const places =
      "html, main, [data-page], [data-slot=message-scroller-viewport], [data-slot=sidebar-content], [role=dialog], [role=menu]"
    const tooWide = [...document.querySelectorAll(places)].filter(
      (element) => element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX !== "visible",
    )
    const frames = "[data-sidebar=sidebar], [role=dialog], [role=menu], main, body"
    const cut = (element: Element, frame: Element) => {
      const ways = element.matches("button, input, textarea")
        ? ["auto", "scroll"]
        : ["auto", "scroll", "hidden", "clip"]
      for (let at = element.parentElement; at !== null && at !== frame; at = at.parentElement) {
        if (at.scrollWidth > at.clientWidth && ways.includes(getComputedStyle(at).overflowX)) return true
      }
      return false
    }
    const outside = [...document.querySelectorAll("a, button, input, textarea, h1, h2, p, [role=switch]")].filter(
      (element) => {
        const frame = element.parentElement?.closest(frames)
        if (!frame || !element.checkVisibility()) return false
        const [{ left, right, width }, edges] = [element.getBoundingClientRect(), frame.getBoundingClientRect()]
        const far = left < edges.left - 1 || right > edges.right + 1 || left < -1 || right > innerWidth + 1
        return width > 1 && far && !cut(element, frame)
      },
    )
    return [...tooWide, ...outside].map(
      ({ tagName, className, textContent }) => `${tagName} ${textContent.slice(0, 60)} .${className}`,
    )
  })

async function visit(page: Page, path: string, heading?: string) {
  await page.evaluate((to) => history.pushState({}, "", to), path)
  if (heading === undefined) await expect(title(page)).not.toBeEmpty()
  else await expect(title(page)).toHaveText(heading)
  await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame)
  })
}

for (const [width, height] of [
  [280, 653],
  [390, 844],
  [1440, 1000],
] as const) {
  test(`with long names and the largest text, nothing is wider than its page at ${width} pixels`, async ({ page }) => {
    const check = await watchPage(page)
    const found: Record<string, string[]> = {}
    const look = async (where: string) => {
      await settled(page)
      const seen = await spills(page)
      if (seen.length > 0) found[where] = seen
    }
    await signIn(page)
    await openSettings(page, "Appearance")
    await page.getByRole("group", { name: "Text size" }).getByRole("button", { name: "Larger" }).click()
    await page.getByRole("link", { name: "Back from settings" }).click()
    await createCharacter(page, NAME)
    await createProject(page, PROJECT)
    await startThreadIn(page, PROJECT, `${LONG}ssammlung`)
    await box(page).fill(MESSAGE)
    await box(page).press("Enter")
    await expect(replies(page, NAME)).toHaveCount(2)
    await expect(sendButton(page)).toBeVisible()
    const home = new URL(page.url()).pathname.replace(/\/t\/.*/, "")
    await page.setViewportSize({ width, height })
    await expect(box(page)).toBeVisible()
    await look("a chat")
    await page.keyboard.press("F2")
    await expect(dialog(page, "Rename thread")).toBeVisible()
    await look("renaming a thread")
    await page.keyboard.press("Escape")
    await page.keyboard.press("ControlOrMeta+k")
    await expect(dialog(page, "Search")).toBeVisible()
    await look("the search")
    await page.keyboard.press("Escape")
    if (width < 768) {
      await page.getByRole("button", { name: "Show the sidebar" }).click()
      await expect(threadIn(page, "main")).toBeVisible()
      await look("the sidebar")
      await page.keyboard.press("Escape")
      await expect(threads(page)).toBeHidden()
    }
    for (const [path, heading] of [
      [`${home}/new`, "New thread"],
      [`${home}/projects`, "Projects"],
      [`${home}/activity`, "Activity"],
      [`${home}/hidden`, "Hidden"],
      [`${home}/archived`, "Archived"],
      ["/v4/settings/characters", "Characters"],
      ["/v4/settings/models", "Models"],
      ["/v4/settings/appearance", "Appearance"],
      ["/v4/settings/notifications", "Notifications"],
      ["/v4/settings/keyboard", "Keyboard"],
      ["/v4/settings/providers", "Providers"],
      ["/v4/settings/providers/fixture", "fixture"],
      ["/v4/settings/usage", "Usage"],
      ["/v4/settings/devices", "Devices"],
      ["/v4/settings/configuration", "Configuration"],
      ["/v4/settings/configuration/chat", undefined],
      ["/v4/settings/export", "Export and import"],
      ["/v4/settings/diagnostics", "Diagnostics"],
    ] as const) {
      await visit(page, path, heading)
      await look(path)
    }
    await visit(page, `${home}/projects`, "Projects")
    await page.locator("[data-page] [data-slot=row] a").first().click()
    await expect(title(page)).toContainText(LONG)
    await look("a project")
    await page
      .getByRole("button", { name: /^Options for/ })
      .first()
      .click()
    await look("its menu")
    expect(found).toEqual({})
    await check()
  })
}

test("a chat's message box stays in reach on a small screen, with a keyboard's worth less of it", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, SENTENCE)
  await page.setViewportSize({ width: 390, height: 380 })
  await box(page).fill(Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n"))
  const field = await box(page).boundingBox()
  expect(field?.y).toBeGreaterThan(0)
  expect((field?.y ?? 0) + (field?.height ?? 0)).toBeLessThan(380)
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeInViewport()
  await expect(replies(page, "wren")).toHaveCount(1)
  await check()
})

test("on a phone the sidebar makes way for the page its menus open", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  await page.getByRole("main").getByRole("button", { name: "Options for Saltmarsh" }).click()
  await choose(page, menuFor(page, "Saltmarsh"), "Pin to sidebar")
  await page.setViewportSize({ width: 390, height: 844 })
  const open = () => page.getByRole("button", { name: "Show the sidebar" }).click()
  await open()
  await threads(page).getByRole("link", { name: "Saltmarsh" }).click({ button: "right" })
  await choose(page, menuFor(page, "Saltmarsh"), "New thread")
  await expect(title(page)).toHaveText("New thread")
  await expect(threads(page)).toHaveCount(0)
  await open()
  await threads(page).locator("[data-slot=dropdown-menu-trigger]").first().click()
  await page.getByRole("menuitem", { name: "Manage characters" }).click()
  await expect(title(page)).toHaveText("Characters")
  await expect(page.getByRole("navigation", { name: "Settings" })).toHaveCount(0)
  await check()
})
