import { readFile } from "node:fs/promises"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import { createCharacter, leaveSettings, openSettings, signIn, title, watchPage } from "./helpers.ts"

test.use({ usageSeed: true })

const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true })

test("what was spent is broken down, narrowed step by step and downloaded", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await openSettings(page, "Usage")
  const spending = region(page, "Spending")
  await expect(spending).toContainText("$5.253 calls")
  await spending.getByRole("button", { name: /^usage-model-a \$3\.50/ }).click()
  await expect(spending.getByRole("combobox", { name: "Group by" })).toContainText("By what it was for")
  await expect(spending).toContainText("$3.502 calls")
  await expect(spending.getByText("Wakes", { exact: true })).toBeVisible()
  await spending.getByRole("button", { name: /^Replies / }).click()
  const only = spending.getByRole("button", { name: /^Only / })
  await expect(only).toHaveText("Only Anthropic, usage-model-a, Replies")
  await expect(spending).toContainText("$3.501 call")

  const arriving = page.waitForEvent("download")
  await spending.getByRole("button", { name: "Download" }).click()
  await page.getByRole("menuitem", { name: "Every call, as CSV" }).click()
  const file = await arriving
  expect(file.suggestedFilename()).toBe("shore-usage.csv")
  const lines = (await readFile(await file.path(), "utf8")).trim().split("\n")
  expect(lines).toHaveLength(2)
  expect(lines[1]).toContain("usage-model-a")

  await only.click()
  await expect(only).toHaveCount(0)
  await expect(spending).toContainText("$5.253 calls")
  await spending.getByRole("combobox", { name: "Period" }).click()
  await page.getByRole("option", { name: "All time" }).click()
  await expect(spending).toContainText("$14.254 calls")
  await spending.getByRole("combobox", { name: "Group by" }).click()
  await page.getByRole("option", { name: "By key" }).click()
  await expect(spending.getByRole("button", { name: /^Anthropic, batch / })).toBeVisible()
  await check()
})

test("unusual calls are explained, and a limit can be kept in sight while chatting", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "nova")
  await openSettings(page, "Usage")
  await expect(region(page, "Limits")).toContainText("Over its limit. It only warns.")
  const unusual = region(page, "Unusual")
  await expect(unusual).toContainText("up to $0.25 may be missing")
  await unusual.getByRole("button", { name: "The calls that missed the cache" }).click()
  await expect(unusual).toContainText("nova wrote the prompt cache again instead of reading it")
  await region(page, "In chats").getByRole("button", { name: "Always" }).click()
  await leaveSettings(page)
  const used = page.getByRole("link", { name: /^Used: / })
  await expect(used).toContainText("%")
  await used.click()
  await expect(title(page)).toHaveText("Usage")
  await region(page, "In chats").getByRole("button", { name: "Never" }).click()
  await leaveSettings(page)
  await expect(used).toHaveCount(0)
  await check()
})
