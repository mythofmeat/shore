import { expect, test } from "../fixtures.ts"
import {
  createCharacter,
  leaveSettings,
  notice,
  openSettings,
  row,
  signIn,
  threads,
  title,
  watchPage,
} from "./helpers.ts"

test("a model is set up for one character or for everyone, and each says what the other has", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await openSettings(page, "Models")
  await row(page, "fast-fixture").getByRole("link").click()
  await expect(title(page)).toHaveText("fast-fixture")
  const settings = page.getByRole("region", { name: "Settings", exact: true })
  const rounds = settings.getByLabel("Tool rounds")
  const save = settings.getByRole("button", { name: "Save", exact: true })
  await settings.getByRole("button", { name: "Everyone", exact: true }).click()
  await rounds.fill("6")
  await rounds.press("Enter")
  await expect(save).toHaveCount(0)
  await settings.getByRole("button", { name: "wren", exact: true }).click()
  await expect(rounds).toHaveValue("")
  await expect(rounds).toHaveAttribute("placeholder", "Default (6)")
  await expect(settings).toContainText("Set for everyone.")
  await rounds.fill("plenty")
  await rounds.press("Enter")
  await expect(notice(page, "Tool rounds needs a number.")).toBeVisible()
  await rounds.fill("3")
  await rounds.press("Enter")
  await expect(save).toHaveCount(0)
  await settings.getByRole("button", { name: "Everyone", exact: true }).click()
  await expect(settings).toContainText("wren has their own: 3.")
  await page.reload()
  await expect(rounds).toHaveValue("3")
  await rounds.fill("")
  await rounds.press("Enter")
  await expect(rounds).toHaveAttribute("placeholder", "Default (6)")
  await check()
})

test("favourites come first, and another model can be made the usual one", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  const inUse = page.getByRole("button", { name: /^claude-opus-4-8/ })
  await expect(inUse).toBeVisible()
  await openSettings(page, "Models")
  await row(page, "fast-fixture").getByRole("button", { name: "Add fast-fixture to favourites" }).click()
  const favourites = page.getByRole("region", { name: "Favourites" })
  await expect(favourites.getByRole("link", { name: /fast-fixture/ })).toBeVisible()
  await favourites.getByRole("link", { name: /fast-fixture/ }).click()
  await page.getByRole("button", { name: "Use for wren" }).click()
  await expect(page.getByText("wren’s usual model")).toBeVisible()
  await expect(page.getByRole("button", { name: "Use for wren" })).toHaveCount(0)
  await leaveSettings(page)
  await expect(page.getByRole("button", { name: /^fast-fixture/ })).toBeVisible()
  await threads(page).getByRole("link", { name: "New thread" }).click()
  await expect(page.getByRole("button", { name: /^fast-fixture/ })).toBeVisible()
  await openSettings(page, "Models")
  await favourites.getByRole("button", { name: "Remove fast-fixture from favourites" }).click()
  await expect(favourites).toHaveCount(0)
  await check()
})

test("models that are left out can be shown", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  await page.getByRole("button", { name: "Fetch again" }).click()
  await expect(notice(page, /model/)).toBeVisible()
  await page.getByRole("link", { name: /^1 model 1 more left out/ }).click()
  await expect(page.getByText("Only from fixture")).toBeVisible()
  await expect(row(page, "vendor/visible")).toBeVisible()
  await expect(row(page, "vendor/hidden")).toHaveCount(0)
  await page.getByRole("button", { name: "Show 1 hidden model" }).click()
  await expect(row(page, "vendor/hidden")).toBeVisible()
  await page.getByRole("button", { name: "Leave out hidden models" }).click()
  await expect(row(page, "vendor/hidden")).toHaveCount(0)
  await page.getByRole("link", { name: "Show them all" }).click()
  await expect(row(page, "fast-fixture")).toBeVisible()
  await page.getByRole("searchbox", { name: "Filter models" }).fill("nothing is called this")
  await expect(page.getByText("No model matches that.")).toBeVisible()
  await check()
})
