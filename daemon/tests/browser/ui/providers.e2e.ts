import { expect, test } from "../fixtures.ts"
import { choose, dialog, menuFor, notice, openSettings, row, signIn, title, watchPage } from "./helpers.ts"

test("a key is checked before it's kept and never shown again, and can be tried, made the only one, and removed", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  await expect(title(page)).toHaveText("fixture")
  await page.getByRole("button", { name: "Add a key" }).click()
  const asked = dialog(page, "Add a key for fixture")
  await asked.getByLabel("Name (optional)").fill("spare")
  await asked.getByLabel("Key", { exact: true }).fill("a-key-the-fixture-turns-away")
  await asked.getByRole("button", { name: "Add", exact: true }).click()
  await expect(asked.getByRole("alert")).toContainText("HTTP 401")
  await expect(asked.getByRole("checkbox", { name: "Save it without checking that it works" })).not.toBeChecked()
  await asked.getByLabel("Key", { exact: true }).fill("private-discovery-fixture-key")
  await asked.getByRole("button", { name: "Add", exact: true }).click()
  await expect(asked).toBeHidden()
  const spare = row(page, "spare")
  await expect(spare).toContainText("Works")
  await expect(spare).toContainText("Stored on Shore’s machine …-key")
  await expect(page.locator("body")).not.toContainText("private-discovery-fixture-key")
  await expect(row(page, "default")).toContainText("In use")

  const act = async (item: string) => {
    await spare.hover()
    await page.getByRole("button", { name: "Options for spare" }).click()
    await choose(page, menuFor(page, "spare"), item)
  }
  await act("Check that it works")
  await expect(notice(page, "spare: 2 models")).toBeVisible()
  await act("Only use this one")
  await expect(page.getByText("Shore only uses spare.")).toBeVisible()
  await expect(
    spare.getByRole("img", { name: "The only one used" }).or(spare.getByLabel("The only one used")),
  ).toBeVisible()
  await act("Let Shore choose")
  await expect(page.getByText("Shore uses the first key that works, from the top.")).toBeVisible()
  await act("Move up")
  await expect(page.locator("[data-slot=row]").first()).toContainText("spare")
  await act("Remove…")
  const removed = dialog(page, "Remove spare?")
  await removed.getByRole("button", { name: "Remove", exact: true }).click()
  await expect(spare).toHaveCount(0)
  await expect(row(page, "default")).toBeVisible()
  await check()
})

test("a provider's models are fetched from its page", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Providers")
  await row(page, "fixture").getByRole("link").click()
  await page.getByRole("button", { name: "Fetch again" }).click()
  await expect(notice(page, /model/)).toBeVisible()
  await page.getByRole("link", { name: /^1 model 1 more left out/ }).click()
  await expect(title(page)).toHaveText("Models")
  await expect(page).toHaveURL(/provider=fixture/)
  await check()
})
