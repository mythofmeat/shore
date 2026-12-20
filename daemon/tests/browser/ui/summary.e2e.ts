import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  createCharacter,
  dialog,
  mine,
  notice,
  replies,
  search,
  send,
  signIn,
  title,
  watchPage,
  writing,
} from "./helpers.ts"

const summaryLine = (page: Page) => page.getByRole("button", { name: "Carries on from a summary" })
const summary = (page: Page) => page.getByRole("log").locator("[data-slot=trace-collapsible-content]").first()

test("a full thread says so, keeps the next message in the box, and takes it once it's summed up", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await page.getByRole("link", { name: "New thread", exact: true }).click()
  await page.getByRole("button", { name: /claude-opus/ }).click()
  await page.getByRole("option", { name: "fast-fixture" }).click()
  await box(page).fill(`Fill it up\n${"the lamp ".repeat(4500)}`)
  await box(page).press("Enter")
  await expect(replies(page, "wren")).toHaveCount(1)
  const full = page.getByRole("alert").filter({ hasText: "This thread is full" })
  await expect(full).toBeVisible()
  await expect(page.getByRole("button", { name: "100% full" })).toBeVisible()

  await box(page).fill("Is there room?")
  await box(page).press("Enter")
  await expect(notice(page, /full/)).toBeVisible()
  await expect(box(page)).toHaveValue("Is there room?")
  await expect(mine(page)).toHaveCount(1)

  await full.getByRole("button", { name: "Sum it up" }).click()
  const asked = dialog(page, "Sum up this thread")
  await asked.getByLabel(/^Turns to keep/).fill("0")
  await asked.getByRole("button", { name: "Sum it up", exact: true }).click()
  await expect(summaryLine(page)).toBeVisible()
  await expect(full).toBeHidden()
  await box(page).press("Enter")
  await expect(replies(page, "wren").last()).toContainText("Is there room?")
  await expect(box(page)).toHaveValue("")
  await check()
})

test("a summary follows what was asked of it, can be edited, and is what the character goes on from", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "Sum up this turn")
  await send(page, "Keep the recent turn")

  await search(page, "Sum up")
  await page.keyboard.press("Enter")
  const asked = dialog(page, "Sum up this thread")
  await asked.getByLabel(/^What matters most/).fill("the oil")
  await asked.getByLabel(/^Turns to keep/).fill("1")
  await asked.getByLabel(/^Turns to keep/).press("Enter")
  await expect(asked).toBeHidden()
  await expect(mine(page)).toHaveCount(1)
  await expect(mine(page)).toContainText("Keep the recent turn")

  await expect(summaryLine(page)).toHaveAttribute("aria-expanded", "false")
  await summaryLine(page).click()
  await expect(summary(page)).toHaveText("They lit the lamp. Above all: the oil")
  await page.getByRole("button", { name: "Edit the summary" }).click()
  const editing = dialog(page, "Edit the summary")
  await expect(editing.getByLabel("What came before")).toBeFocused()
  await editing.getByLabel("What came before").fill("They put the lamp out.")
  await editing.getByRole("button", { name: "Save", exact: true }).click()
  await expect(editing).toBeHidden()
  await expect(summary(page), "editing leaves the summary open").toHaveText("They put the lamp out.")
  await page.reload()
  await summaryLine(page).click()
  await expect(summary(page)).toHaveText("They put the lamp out.")

  await page.getByRole("button", { name: "Thread options" }).click()
  await page.getByRole("menuitem", { name: "Sum up…" }).click()
  await asked.getByLabel(/^Turns to keep/).fill("0")
  await asked.getByRole("button", { name: "Sum it up", exact: true }).click()
  await expect(mine(page)).toHaveCount(0)
  await expect(summaryLine(page)).toBeVisible()
  await box(page).fill("What now?")
  await box(page).press("Enter")
  await expect(writing(page)).toHaveCount(0)
  await expect(replies(page, "wren").last(), "the next reply is asked for with the summary first").toContainText(
    /Handover summary:\]\s*They lit the lamp\.\s*\[End of handover\./,
  )

  await page.getByRole("button", { name: /^Read what came before/ }).click()
  await expect(page.getByRole("status").filter({ hasText: "Earlier in this thread" })).toBeVisible()
  await expect(mine(page)).toContainText("Keep the recent turn")
  await expect(summaryLine(page)).toBeVisible()
  await expect(page.getByRole("button", { name: "Summed up here" })).toBeVisible()
  await page.getByRole("button", { name: "Back to now" }).first().click()
  await expect(mine(page)).toContainText("What now?")
  await expect(title(page)).toHaveText("main")
  await check()
})
