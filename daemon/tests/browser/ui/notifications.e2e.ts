import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  createCharacter,
  createThread,
  leaveSettings,
  mine,
  openSettings,
  signIn,
  threadIn,
  title,
  watchPage,
} from "./helpers.ts"

declare global {
  var shown: { title: string; body: string | undefined; click: () => void; closed: boolean }[]
  var away: boolean
}

const standInForNotifications = (page: Page) =>
  page.addInitScript(() => {
    globalThis.shown = []
    globalThis.away = false
    class Shown {
      static readonly permission = "granted"
      static readonly requestPermission = () => Promise.resolve("granted")
      onclick: (() => void) | null = null
      readonly #at: number
      constructor(name: string, { body }: NotificationOptions = {}) {
        this.#at = globalThis.shown.push({ title: name, body, click: () => this.onclick?.(), closed: false }) - 1
      }
      close() {
        const made = globalThis.shown[this.#at]
        if (made) made.closed = true
      }
    }
    Object.defineProperty(globalThis, "Notification", { value: Shown })
    document.hasFocus = () => !globalThis.away
  })

const told = (page: Page) =>
  page.evaluate(() => globalThis.shown.map(({ title: name, body }) => `${name}: ${body ?? ""}`))

test("a reply is told about while Shore is open but not looked at, and a click on it opens its thread", async ({
  page,
}) => {
  const check = await watchPage(page)
  await standInForNotifications(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createThread(page, "Tide pools")
  expect(await told(page), "nothing until it's wanted").toEqual([])
  await openSettings(page, "Notifications")
  const choice = (name: string) =>
    page.getByRole("group", { name: "Show them" }).getByRole("button", { name, exact: true })
  await choice("While Shore is open").click()
  await expect(choice("While Shore is open")).toHaveAttribute("aria-pressed", "true")
  await leaveSettings(page)
  await expect(title(page)).toHaveText("Tide pools")
  await box(page).fill("What did you find?")
  await box(page).press("Enter")
  await expect(page.getByRole("article").last()).toContainText(/Answer \d+: What did you find\?/)
  expect(await told(page), "not while it's being looked at").toEqual([])

  await box(page).fill("And now?")
  await page.evaluate(() => {
    globalThis.away = true
  })
  await box(page).press("Enter")
  await expect.poll(() => told(page)).toEqual([expect.stringMatching(/^Tide pools · wren: Answer \d+: And now\?$/)])
  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")
  await page.evaluate(() => {
    globalThis.away = false
    globalThis.shown[0]?.click()
  })
  await expect(title(page)).toHaveText("Tide pools")
  await expect(mine(page).last()).toContainText("And now?")
  await check()
})
