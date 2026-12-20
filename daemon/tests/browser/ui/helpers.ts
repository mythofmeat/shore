import type { Locator, Page } from "@playwright/test"
import { expect } from "../fixtures.ts"
import { PASSWORD } from "../helpers.ts"

export { PASSWORD, watchPage } from "../helpers.ts"

export const header = (page: Page) => page.locator("[data-slot=sidebar-inset] > header")
export const title = (page: Page) => page.getByRole("heading", { level: 1 })
export const box = (page: Page) => page.getByRole("textbox", { name: /^Message / })
export const sendButton = (page: Page) => page.getByRole("button", { name: "Send", exact: true })
export const stopButton = (page: Page) => page.getByRole("button", { name: "Stop", exact: true })

const articles = (page: Page) => page.getByRole("log").getByRole("article")

export const writing = (page: Page) => articles(page).and(page.locator("[aria-busy]"))
export const mine = (page: Page) => page.getByRole("article", { name: "You", exact: true })
export const replies = (page: Page, character: string) =>
  page.getByRole("article", { name: character, exact: true }).and(page.locator(":not([aria-busy])"))

export const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name })
export const notice = (page: Page, text: string | RegExp) => page.locator("[data-slot=toast]").filter({ hasText: text })

export const menuFor = (page: Page, name: string) => page.getByRole("menu", { name: `Options for ${name}` })

export const threads = (page: Page) => page.getByRole("navigation", { name: "Threads" })
export const threadRows = (page: Page) => threads(page).locator("[data-thread]")
export const threadIn = (page: Page, name: string): Locator =>
  threadRows(page)
    .getByRole("link")
    .filter({ has: page.getByText(name, { exact: true }) })

export const threadNames = (page: Page) =>
  threadRows(page).locator("[data-slot=sidebar-menu-button] > span:first-child > span:first-child")
export const groupNames = (page: Page) => threads(page).locator("[data-slot=sidebar-group-label]")

export async function threadMenu(page: Page, name: string) {
  await threadIn(page, name).click({ button: "right" })
  await expect(menuFor(page, name)).toBeVisible()
  return menuFor(page, name)
}

export async function openSettings(page: Page, name: string) {
  await threads(page).getByRole("link", { name: "Settings", exact: true }).click()
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name, exact: true }).click()
  await expect(title(page)).toHaveText(name)
}

export async function leaveSettings(page: Page) {
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Back" }).click()
  await expect(threads(page)).toBeVisible()
}

export async function goTo(page: Page, place: string) {
  await threads(page)
    .getByRole("link", { name: new RegExp(`^${place}`) })
    .click()
  await expect(title(page)).toHaveText(place)
}

export const row = (page: Page, name: string) =>
  page
    .locator("[data-page]")
    .locator("[data-slot=row]")
    .filter({ has: page.getByText(name, { exact: true }) })

export const rowNames = (page: Page, section?: string) =>
  (section === undefined
    ? page.locator("[data-page]")
    : page.getByRole("region", { name: section, exact: true })
  ).locator("[data-slot=row] a > span:first-of-type > span:first-child")

export async function choose(page: Page, menu: Locator, ...items: (string | RegExp)[]) {
  await expect(menu).toBeVisible()
  for (const item of items) {
    await page
      .getByRole("menuitem", { name: item })
      .or(page.getByRole("menuitemradio", { name: item }))
      .last()
      .click()
  }
}

export async function moveToProject(page: Page, thread: string, project: string) {
  await choose(page, await threadMenu(page, thread), "Move to project", project)
  await expect(threadIn(page, thread)).toContainText(project)
}

export async function startThreadIn(page: Page, project: string, message: string) {
  await threads(page).getByRole("link", { name: "New thread" }).click()
  await expect(title(page)).toHaveText("New thread")
  await box(page).fill(message)
  const chosen = page.getByRole("button", { name: /^Project: / })
  await chosen.click()
  await page.getByRole("menuitemradio", { name: project, exact: true }).click()
  await expect(chosen).toHaveText(project)
  await expect(box(page), "what was typed comes along").toHaveValue(message)
  await box(page).press("Enter")
  await expect(title(page)).toHaveText(message)
  await expect(sendButton(page)).toBeVisible()
  await expect(writing(page)).toHaveCount(0)
}

export async function saved(page: Page, work: () => Promise<void>) {
  const answered = page.waitForResponse((response) => response.url().endsWith("/api/preferences"))
  await work()
  expect((await answered).ok()).toBe(true)
}

export const groupByProject = (page: Page) =>
  saved(page, async () => {
    await openSettings(page, "Appearance")
    await page.getByRole("switch", { name: "Group threads by project" }).click()
    await leaveSettings(page)
  })

export async function anotherTab(page: Page, path: string, text: string) {
  const other = await page.context().newPage()
  await other.addInitScript("document.hasFocus = () => false")
  await other.goto(path)
  await send(other, text)
  await other.close()
}

export async function createProject(page: Page, name: string) {
  await goTo(page, "Projects")
  await page.getByRole("button", { name: "New project", exact: true }).click()
  const asked = dialog(page, "New project")
  await asked.getByLabel("Name", { exact: true }).fill(name)
  await asked.getByRole("button", { name: "Create", exact: true }).click()
  await expect(asked).toBeHidden()
  await expect(title(page)).toHaveText(name)
}

export async function signIn(page: Page, path = "/v4") {
  await page.goto(path)
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(page.getByRole("button", { name: /^(Show|Hide) the sidebar$/ })).toBeVisible()
}

export async function openSearch(page: Page) {
  await page.keyboard.press("ControlOrMeta+k")
  const asked = page.getByPlaceholder("Search threads, settings, actions")
  await expect(asked).toBeFocused()
  return asked
}

export async function search(page: Page, text: string) {
  const asked = await openSearch(page)
  await asked.fill(text)
  await expect(page.getByRole("option").first()).toBeVisible()
}

export async function createCharacter(page: Page, name: string) {
  await search(page, "New character")
  await page.keyboard.press("Enter")
  const asked = dialog(page, "New character")
  await asked.getByLabel("Name").fill(name)
  await asked.getByRole("button", { name: "Create", exact: true }).click()
  await expect(asked).toBeHidden()
  await expect(box(page)).toHaveAccessibleName(`Message ${name}`)
}

export async function send(page: Page, text: string) {
  await expect(page.locator("[aria-busy=false]").filter({ has: page.getByRole("log") })).toBeVisible()
  const before = await articles(page).count()
  await box(page).fill(text)
  await box(page).press("Enter")
  await expect(articles(page)).toHaveCount(before + 2)
  await expect(sendButton(page)).toBeVisible()
  await expect(writing(page)).toHaveCount(0)
}

export async function createThread(page: Page, name: string) {
  await threads(page).getByRole("link", { name: "New thread" }).click()
  await expect(title(page)).toHaveText("New thread")
  await box(page).fill(name)
  await box(page).press("Enter")
  await expect(title(page)).toHaveText(name)
  await expect(sendButton(page)).toBeVisible()
  await expect(writing(page)).toHaveCount(0)
}

export const settled = (page: Page) =>
  page.evaluate(async () => {
    const running = document
      .getAnimations()
      .filter(({ timeline }) => timeline === document.timeline)
      .filter(({ effect }) => effect?.getComputedTiming().endTime !== Infinity)
    const { promise: enough, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 1000)
    await Promise.race([Promise.allSettled(running.map((animation) => animation.finished)), enough])
  })

type Answer = (args: Record<string, unknown>) => unknown

export async function answerInstead(page: Page, answers: Record<string, Answer>) {
  const asked: [operation: string, args: Record<string, unknown>][] = []
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer()
    const finish = (rid: unknown, how: object) => socket.send(JSON.stringify({ type: "request_finished", rid, ...how }))
    const take = async (frame: string | Buffer) => {
      const { type, rid, name, args } = JSON.parse(frame.toString()) as Record<string, unknown>
      const answer = type === "command" ? answers[String(name)] : undefined
      if (answer === undefined) {
        server.send(frame)
        return
      }
      const given = args as Record<string, unknown>
      asked.push([String(name), given])
      try {
        const data = await answer(given)
        if (data === undefined) {
          server.send(frame)
          return
        }
        socket.send(JSON.stringify({ type: "command_output", rid, name, data }))
        finish(rid, { outcome: "completed" })
      } catch (error) {
        finish(rid, { outcome: "failed", error: { code: "provider_error", message: (error as Error).message } })
      }
    }
    socket.onMessage((frame) => void take(frame))
    server.onMessage((frame) => socket.send(frame))
  })
  return asked
}

export async function switchTo(page: Page, name: string) {
  await threads(page).locator("[data-slot=dropdown-menu-trigger]").first().click()
  await page.getByRole("menuitem", { name }).click()
  await expect(box(page)).toHaveAccessibleName(`Message ${name}`)
}
