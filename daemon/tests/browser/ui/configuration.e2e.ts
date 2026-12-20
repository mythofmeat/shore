import { expect, test } from "../fixtures.ts"
import {
  answerInstead,
  box,
  createCharacter,
  notice,
  openSettings,
  search,
  signIn,
  stopButton,
  title,
  watchPage,
} from "./helpers.ts"

test("a setting is found, changed, kept, and Esc takes back what was typed", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Configuration")
  const filter = page.getByRole("searchbox", { name: "Filter settings" })
  await filter.fill("chat.max_retries")
  const retries = page.getByRole("main").getByRole("textbox").last()
  const before = await retries.inputValue()
  await retries.fill("7")
  await expect(page.getByRole("button", { name: "Save" })).toBeVisible()
  await retries.press("Escape")
  await expect(retries).toHaveValue(before)
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)
  await retries.fill("7")
  await retries.press("Enter")
  await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0)
  await page.reload()
  await expect(title(page)).toHaveText("Configuration")
  await filter.fill("chat.max_retries")
  await expect(retries).toHaveValue("7")
  await check()
})

test("a setting picked in search is shown, also when the page is open already", async ({ page }) => {
  const check = await watchPage(page)
  await answerInstead(page, {
    character_info: ({ name }) => ({
      name,
      active: true,
      config_dir: "/config/wren",
      workspace_dir: "/workspace/wren",
      prompt_files: [],
      has_config_override: true,
      pending_deferred_edits: [],
      data_dir: "/data/wren",
      has_data: true,
    }),
  })
  await signIn(page)
  await createCharacter(page, "wren")
  const pick = async (key: string) => {
    await search(page, key)
    await page.getByRole("option", { name: key }).first().click()
  }
  const filter = page.getByRole("searchbox", { name: "Filter settings" })
  await pick("chat.max_retries")
  await expect(filter).toHaveValue("chat.max_retries")
  await expect(page.getByText("wren has their own configuration file.", { exact: false })).toBeVisible()
  await pick("images.read.quality")
  await expect(filter).toHaveValue("images.read.quality")
  await filter.press("End")
  await filter.pressSequentially("x")
  await expect(filter).toHaveValue("images.read.qualityx")
  await expect(page).not.toHaveURL(/find/)
  await pick("images.read.quality")
  await expect(filter).toHaveValue("images.read.quality")
  await check()
})

test("Diagnostics shows what is running right now, and links to it", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await box(page).fill("hold this request")
  await box(page).press("Enter")
  await expect(stopButton(page)).toBeVisible()
  await openSettings(page, "Diagnostics")
  const now = page.getByRole("region", { name: "Right now" })
  await expect(now.getByRole("link")).toHaveCount(1)
  await expect(now.getByRole("link")).toContainText("wren")
  await now.getByRole("link").click()
  await stopButton(page).click()
  await openSettings(page, "Diagnostics")
  await expect(now).toContainText("Nobody is replying, awake or summing up.")
  await check()
})

test("a default model says when a character keeps the one chosen for them", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await openSettings(page, "Models")
  await page.getByRole("link", { name: /^fast-fixture/ }).click()
  await page.getByRole("button", { name: "Use for wren" }).click()
  await expect(page.getByText("wren’s usual model")).toBeVisible()
  await page.getByRole("link", { name: "Configuration", exact: true }).click()
  await page.getByRole("searchbox", { name: "Filter settings" }).fill("chat.model")
  const model = page.getByRole("main").getByRole("combobox").or(page.getByRole("main").getByRole("textbox")).first()
  await model.fill("openrouter:vendor-fixture")
  await model.press("Enter")
  await expect(notice(page, "fast-fixture stays in use here, because it was chosen directly.")).toBeVisible()
  await check()
})
