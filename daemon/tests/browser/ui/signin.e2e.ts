import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import { dialog, openSettings, PASSWORD, signIn, threads, title, watchPage } from "./helpers.ts"

test("a wrong password is refused in plain words, and the right one connects", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", ({ violatedDirective }) => {
      sessionStorage.setItem("violated", violatedDirective)
    })
  })
  await page.goto("/v4")
  await expect(page.getByRole("heading", { name: "Sign in to Shore" })).toBeVisible()
  const go = page.getByRole("button", { name: "Sign in", exact: true })
  const field = page.getByLabel("Password", { exact: true })
  await expect(go).toBeDisabled()
  await expect(field).toHaveAttribute("type", "password")
  await expect(field).toBeFocused()
  await field.fill("not the password")
  await go.click()
  await expect(page.getByRole("alert")).toHaveText("That password isn’t right")
  await field.fill(PASSWORD)
  await page.keyboard.press("Enter")
  await expect(threads(page)).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "default")
  expect(await page.evaluate(() => sessionStorage.getItem("violated"))).toBeNull()
  expect(errors).toEqual([])
})

test("a sign-in code signs in another browser once, and its link leaves no trace", async ({
  page,
  browser,
  baseURL,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Devices")
  await page.getByRole("button", { name: "Sign in another device" }).click()
  const shown = dialog(page, "Sign in another device")
  const address = shown.getByLabel("This Shore’s address, as the other device reaches it")
  await expect(address).toHaveValue("")
  await address.fill("localhost:7340")
  await expect(shown.getByRole("alert")).toHaveText("Only this computer can open that one.")
  await address.fill("not an address")
  await expect(shown.getByRole("alert")).toContainText("That isn’t an address.")
  await address.fill("my-computer:7340")
  await expect(shown.getByRole("img", { name: "The sign-in link, as a code" })).toBeVisible()
  const link = (await shown.getByText(/#login=/).textContent()) ?? ""
  expect(link).toMatch(/^http:\/\/my-computer:7340\/v4\/#login=[A-Za-z0-9_-]{43}$/)
  const opened = link.replace("http://my-computer:7340", baseURL ?? "")
  const phone = await (await browser.newContext()).newPage()
  const checkPhone = await watchPage(phone)
  await phone.goto(opened)
  await expect(threads(phone)).toBeVisible()
  expect(new URL(phone.url()).hash).toBe("")
  await checkPhone()
  const late = await (await browser.newContext()).newPage()
  await late.goto(opened)
  await expect(late.getByRole("alert")).toContainText("expired or was already used")
  await expect(late.getByLabel("Password", { exact: true })).toBeVisible()
  await check()
})

test("settings are the same at another address, and a change arrives when the page is next looked at", async ({
  page,
  browser,
  baseURL,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Appearance")
  await page.getByRole("group", { name: "Theme" }).getByRole("button", { name: "Fog" }).click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "fog")
  const settings = page.getByRole("navigation", { name: "Settings" })
  await settings.getByRole("link", { name: "Keyboard", exact: true }).click()
  const vim = page.getByRole("switch", { name: "Vim keys" })
  await vim.click()
  await expect(vim).toBeChecked()

  const elsewhere = await (await browser.newContext()).newPage()
  const checkElsewhere = await watchPage(elsewhere)
  const other = (baseURL ?? "").replace("127.0.0.1", "localhost")
  expect(other).not.toBe(baseURL)
  await signIn(elsewhere, `${other}/v4/settings/keyboard`)
  await expect(title(elsewhere)).toHaveText("Keyboard")
  await expect(elsewhere.locator("html")).toHaveAttribute("data-theme", "fog")
  const there = elsewhere.getByRole("switch", { name: "Vim keys" })
  await expect(there).toBeChecked()
  await elsewhere.reload()
  await expect(elsewhere.locator("html")).toHaveAttribute("data-theme", "fog")
  await there.click()
  await expect(there).not.toBeChecked()
  await expect(async () => {
    await page.evaluate(() => dispatchEvent(new Event("focus")))
    await expect(vim).not.toBeChecked({ timeout: 300 })
  }).toPass()
  await checkElsewhere()
  await check()
})

const inV3 = (page: Page) => page.getByText("Connected", { exact: true })

test("both versions are there at once: v4 is a switch in each, and the one left on is the one that opens", async ({
  page,
}) => {
  const check = await watchPage(page)
  const useV4 = page.getByRole("switch", { name: "Use v4" })
  await page.goto("/workspace")
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(inV3(page)).toBeVisible()
  await page.goto(`${new URL(page.url()).pathname}#settings/appearance`)
  await expect(useV4).not.toBeChecked()
  await useV4.click()
  await expect(page, "the same page of the other one").toHaveURL(/\/v4\/settings\/appearance$/)
  await expect(title(page)).toHaveText("Appearance")
  await expect(useV4).toBeChecked()
  await page.goto("/")
  await expect(threads(page), "v4 is what opens from now on").toBeVisible()
  await expect(page).toHaveURL(/\/v4/)
  await openSettings(page, "Appearance")
  await useV4.click()
  await expect(inV3(page)).toBeVisible()
  await expect(page).not.toHaveURL(/\/v4/)
  await page.goto("/workspace")
  await expect(inV3(page)).toBeVisible()
  await expect(page).not.toHaveURL(/\/v4/)
  await check()
})

const leavesV4 = async (page: Page, leave: () => Promise<void>) => {
  await page.evaluate(() => localStorage.setItem("shore.interface", "v4"))
  await leave()
  for (const _ of ["now", "and from now on"]) {
    await expect(page.getByLabel("Password", { exact: true }).or(inV3(page))).toBeVisible()
    await expect(page).not.toHaveURL(/\/v4/)
    await page.goto("/")
  }
}

test("when v4 doesn't start, its page says so after a while and leads back to v3", async ({ page }) => {
  await page.route(/\/assets\/ui-index-[^/]+\.js$/, (route) => route.abort())
  await page.goto("/v4")
  const late = page.getByRole("heading", { name: "Shore hasn’t started yet" })
  await expect(late, "not while it may still start").toBeHidden()
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) animation.finish()
  })
  await expect(late).toBeVisible()
  await leavesV4(page, () => page.getByRole("link", { name: "Go back to v3" }).click())
})

test("when v4 breaks, it says why and leads back to v3", async ({ page }) => {
  await signIn(page)
  await page.evaluate(() => {
    Array.prototype.toSorted = () => {
      throw new Error("Broken on purpose.")
    }
    history.pushState({}, "", "/v4/settings/characters")
  })
  await expect(page.getByRole("heading", { name: "This page broke" })).toBeVisible()
  await expect(page.getByRole("alert")).toContainText("Broken on purpose.")
  await leavesV4(page, () => page.getByRole("button", { name: "Go back to v3" }).click())
})
