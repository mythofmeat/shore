import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  choose,
  createCharacter,
  createThread,
  dialog,
  mine,
  replies,
  search,
  send,
  signIn,
  threadIn,
  title,
  watchPage,
} from "./helpers.ts"

const act = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "Thread options" }).click()
  await choose(page, page.getByRole("menu"), item)
}

test("a fork starts a thread with the latest turns, and the first one stays as it was", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  for (const text of ["One", "Two", "Three"]) await send(page, text)
  await act(page, "Fork…")
  const asked = dialog(page, "Fork “main”")
  const fork = asked.getByRole("button", { name: "Fork", exact: true })
  await expect(fork).toBeDisabled()
  await asked.getByLabel("Title").fill("What if")
  await asked.getByLabel("How many of the latest turns to keep").fill("0")
  await expect(fork, "none isn't a fork").toBeDisabled()
  await asked.getByLabel("How many of the latest turns to keep").fill("2")
  await fork.click()
  await expect(title(page)).toHaveText("What if")
  await expect(mine(page)).toHaveCount(2)
  await expect(mine(page).first()).toContainText("Two")
  await expect(box(page)).toBeFocused()
  await send(page, "Four")
  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")
  await expect(mine(page)).toHaveCount(3)
  await check()
})

test("a system message is added without asking for a reply, and another take is asked for with a reason", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "One")
  await act(page, "Add a system message…")
  const asked = dialog(page, "Add a system message")
  await asked.getByRole("textbox", { name: "System message" }).fill("The tide is coming in.")
  await asked.getByRole("button", { name: "Add", exact: true }).click()
  await expect(page.getByRole("article").last()).toContainText("The tide is coming in.")
  await expect(replies(page, "wren")).toHaveCount(1)
  await replies(page, "wren").hover()
  await replies(page, "wren").getByRole("button", { name: "Answer again" }).click()
  await expect(replies(page, "wren"), "the reply before it can still be answered again").toContainText("2 of 2")

  await createThread(page, "Two")
  const reply = replies(page, "wren")
  await reply.hover()
  await reply.getByRole("button", { name: "More" }).click()
  await choose(page, page.getByRole("menu"), "Another take…")
  const take = dialog(page, "Another take")
  await take.getByLabel("Anything else? (optional)").fill("Say it more plainly")
  await take.getByRole("button", { name: "Ask", exact: true }).click()
  await expect(take).toBeHidden()
  await expect(reply).toContainText("2 of 2")
  await expect(reply.getByRole("button", { name: "Previous answer" })).toBeVisible()
  await check()
})

test("a message has an address that opens it, even from another thread", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  for (const text of ["The lighthouse keeper", "Two", "Three"]) await send(page, text)
  const wanted = mine(page).first()
  const ref = (await wanted.getAttribute("data-message")) ?? ""
  const address = new URL(page.url()).pathname
  await createThread(page, "elsewhere")
  await page.goto(`${address}?message=${ref}`)
  await expect(title(page)).toHaveText("main")
  await expect(wanted).toHaveAttribute("data-found", "true")
  await expect(wanted).toBeInViewport()
  await expect(page, "its address is the thread's again").toHaveURL(new RegExp(`${address}$`))

  await threadIn(page, "elsewhere").click()
  await expect(title(page)).toHaveText("elsewhere")
  await page.evaluate((to) => history.pushState({}, "", to), `${address}?message=${ref}`)
  await expect(title(page), "a link from another thread opens it too").toHaveText("main")
  await expect(wanted).toHaveAttribute("data-found", "true")
  await expect(page).toHaveURL(new RegExp(`${address}$`))
  await expect(page.locator("[data-slot=toast]")).toHaveCount(0)
  await check()
})

test("the day changes at midnight, and what was today is yesterday", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "One")
  const day = page.getByRole("separator")
  await expect(day).toHaveText("Today")
  await page.clock.install({ time: new Date() })
  await page.reload()
  await expect(day).toHaveText("Today")
  await page.clock.fastForward("24:00:00")
  await expect(day).toHaveText("Yesterday")
  await check()
})

test("a thread's pictures are gathered in one place, and can be turned through and seen at full size", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await act(page, "Pictures…")
  const shown = dialog(page, "Pictures")
  await expect(shown).toContainText("There are none.")
  await page.keyboard.press("Escape")
  await send(page, "send picture fixture")
  await page.getByLabel("Files to add").setInputFiles({
    name: "map.png",
    mimeType: "image/png",
    buffer: await page.screenshot(),
  })
  await send(page, "Here's the map")
  await act(page, "Pictures…")
  await shown.getByRole("button", { name: "Open map.png" }).click()
  const map = dialog(page, "map.png")
  const size = async () => (await map.getByRole("img", { name: "map.png" }).boundingBox())?.width ?? 0
  await map.getByRole("button", { name: "Show map.png at full size" }).click()
  await expect.poll(size).toBe(1440)
  await map.getByRole("button", { name: "Fit map.png to the window" }).click()
  await expect.poll(size).toBeLessThan(1100)
  await page.keyboard.press("ArrowLeft")
  await expect(dialog(page, "lighthouse.png")).toContainText("1 of 2")
  await page.keyboard.press("ArrowLeft")
  await page.keyboard.press("ArrowRight")
  await expect(map).toContainText("2 of 2")
  await check()
})

test("search finds threads and settings, and opens them", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createThread(page, "Tide pools")
  await createThread(page, "The road north")
  await search(page, "pools")
  await page.getByRole("option", { name: /^Tide pools/ }).click()
  await expect(title(page)).toHaveText("Tide pools")
  await search(page, "vim keys")
  await page.getByRole("option", { name: /^Keyboard/ }).click()
  await expect(title(page)).toHaveText("Keyboard")
  await check()
})

test("an address that leads nowhere says so, and leads back", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await page.goto("/v4/nowhere/in/particular")
  await expect(title(page)).toHaveText("Nothing here")
  await page.getByRole("link", { name: "Go to your threads" }).click()
  await expect(box(page)).toHaveAccessibleName("Message wren")
  await page.goto("/v4/c/wren/t/no-such-thread")
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  await check()
})
