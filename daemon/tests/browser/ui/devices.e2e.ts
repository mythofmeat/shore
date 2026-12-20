import type { Browser } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import { dialog, notice, openSettings, PASSWORD, row, signIn, threads, watchPage } from "./helpers.ts"

const another = async (browser: Browser, baseURL = "") => await (await browser.newContext({ baseURL })).newPage()

test("changing the password takes the old one, and the new one signs in from then on", async ({
  page,
  browser,
  baseURL,
}) => {
  const check = await watchPage(page)
  const next = "a brand new password"
  await signIn(page)
  await openSettings(page, "Devices")
  await page.getByRole("button", { name: "Change…" }).click()
  const asked = dialog(page, "Change the password")
  const change = asked.getByRole("button", { name: "Change", exact: true })
  await asked.getByLabel("The one you have now").fill("not it")
  await asked.getByLabel("New password", { exact: true }).fill(next)
  await asked.getByLabel("New password again").fill("something else")
  await expect(asked.getByRole("alert")).toHaveText("The passwords are different.")
  await expect(change).toBeDisabled()
  await asked.getByLabel("New password again").fill(next)
  await change.click()
  await expect(asked.getByRole("alert")).toHaveText("That password isn’t right")
  await asked.getByLabel("The one you have now").fill(PASSWORD)
  await change.click()
  await expect(notice(page, "Password changed")).toBeVisible()
  await expect(asked).toBeHidden()

  const other = await another(browser, baseURL)
  await other.goto("/v4")
  await other.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await other.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(other.getByRole("alert")).toHaveText("That password isn’t right")
  await other.getByLabel("Password", { exact: true }).fill(next)
  await other.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(threads(other)).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: "Change…" }), "this one stays signed in").toBeVisible()
  await check()
})

test("another browser is signed out from here, and so is this one", async ({ page, browser, baseURL }) => {
  const check = await watchPage(page)
  await signIn(page)
  const other = await another(browser, baseURL)
  await signIn(other)
  await openSettings(page, "Devices")
  const signedIn = page.getByRole("region", { name: "Signed in" }).locator("[data-slot=row]")
  await expect(signedIn).toHaveCount(2)
  await expect(signedIn.first()).toContainText("This one")
  await signedIn.last().hover()
  await signedIn
    .last()
    .getByRole("button", { name: /^Sign out/ })
    .click()
  await expect(notice(page, /^Signed out/)).toBeVisible()
  await expect(signedIn).toHaveCount(1)
  await expect(other.getByRole("heading", { name: "Sign in to Shore" })).toBeVisible()

  await signedIn.getByRole("button", { name: /^Sign out/ }).click()
  await dialog(page, "Sign out here?").getByRole("button", { name: "Sign out", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Sign in to Shore" })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("heading", { name: "Sign in to Shore" })).toBeVisible()
  await check()
})

test("a script's key is shown once, does only what it was made for, and stops working once deleted", async ({
  page,
  playwright,
  baseURL,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Devices")
  await page.getByRole("button", { name: "New key" }).click()
  const asked = dialog(page, "New key")
  await asked.getByLabel("Name").fill("Phone 12")
  await expect(asked.getByRole("button", { name: "Make the key" })).toBeDisabled()
  await asked.getByPlaceholder("Search").fill("list_characters")
  await asked.getByRole("option").first().click()
  await expect(asked).toContainText("1 chosen")
  await asked.getByRole("button", { name: "Make the key" }).click()
  const made = dialog(page, "The key for Phone 12")
  const example = (await made.locator("pre").textContent()) ?? ""
  const [, token = ""] = /Bearer (\S+)"/.exec(example) ?? []
  expect(example).toContain(`${baseURL ?? ""}/api/op/list_characters`)
  await expect(made.getByText(token, { exact: true })).toBeVisible()
  await made.getByRole("button", { name: "Done" }).click()
  await expect(page.locator("body")).not.toContainText(token)

  const script = await playwright.request.newContext({
    baseURL: baseURL ?? "",
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  })
  const call = async (operation: string) => (await script.post(`/api/op/${operation}`, { data: {} })).status()
  expect(await call("list_characters")).toBe(200)
  expect(await call("list_providers"), "not what it was made for").toBe(403)
  const key = row(page, "Phone 12")
  await key.hover()
  await key.getByRole("button", { name: "Delete Phone 12" }).click()
  await dialog(page, "Delete Phone 12?").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(key).toHaveCount(0)
  expect(await call("list_characters")).toBe(401)
  await script.dispose()
  await check()
})
