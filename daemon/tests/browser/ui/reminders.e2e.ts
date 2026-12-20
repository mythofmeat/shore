import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  choose,
  createCharacter,
  createProject,
  dialog,
  goTo,
  menuFor,
  notice,
  row,
  signIn,
  switchTo,
  watchPage,
} from "./helpers.ts"

test("a reminder is set, changed, cancelled and brought back, and shows where it belongs", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  await goTo(page, "Activity")
  await page.getByRole("button", { name: "New reminder" }).click()
  const made = dialog(page, "New reminder")
  await made.getByLabel("Note").fill("Look at the tide tables")
  await made.getByLabel("When").fill("2031-03-04T09:30")
  await made.getByLabel("Repeat").click()
  await page.getByRole("option", { name: "Every day" }).click()
  await made.getByLabel("Project").click()
  await page.getByRole("option", { name: "Saltmarsh" }).click()
  await made.getByRole("button", { name: "Set it" }).click()
  await expect(made).toBeHidden()
  const shown = page.locator("[data-reminder]")
  await expect(shown).toHaveCount(1)
  await expect(shown).toContainText("Look at the tide tables")
  await expect(shown).toContainText("Saltmarsh · Daily")
  await expect(shown).toContainText(/4 Mar|Mar 4/)

  await shown.getByRole("button", { name: /^Look at the tide tables/ }).click()
  const edited = dialog(page, "Edit reminder")
  await expect(edited).toContainText("Set by you today")
  await expect(edited.getByLabel("When")).toHaveValue("2031-03-04T09:30")
  await edited.getByLabel("Note").fill("Look at the moon")
  await edited.getByLabel("Repeat").click()
  await page.getByRole("option", { name: "Never" }).click()
  await edited.getByRole("button", { name: "Save" }).click()
  await expect(edited).toBeHidden()
  await expect(shown).toContainText("Look at the moon")
  await expect(shown).not.toContainText("Daily")

  await goTo(page, "Projects")
  await page
    .locator("[data-page]")
    .getByRole("link", { name: /^Saltmarsh/ })
    .click()
  await expect(shown, "it's on its project's page too").toContainText("Look at the moon")
  await shown.hover()
  await page.getByRole("button", { name: "Options for Look at the moon" }).click()
  await choose(page, menuFor(page, "Look at the moon"), "Cancel this reminder")
  await expect(shown).toHaveCount(0)
  await notice(page, "Reminder cancelled").getByRole("button", { name: "Undo" }).click()
  await expect(shown).toContainText("Look at the moon")
  await goTo(page, "Activity")
  await expect(shown).toContainText("Look at the moon")
  await check()
})

async function remind(page: Page, note: string, project?: string) {
  await page.getByRole("button", { name: "New reminder", exact: true }).click()
  const asked = dialog(page, "New reminder")
  await asked.getByLabel("Note").fill(note)
  await asked.getByLabel("When").fill("2031-03-04T09:30")
  if (project !== undefined) {
    await asked.getByLabel("Project").click()
    await page.getByRole("option", { name: project }).click()
  }
  await asked.getByRole("button", { name: "Set it", exact: true }).click()
  await expect(asked).toBeHidden()
}

test("Undo goes away with its character, and a reminder comes back without a project archived since", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "heron")
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  await goTo(page, "Activity")
  await remind(page, "Look at the moon", "Saltmarsh")
  const moon = page.locator("[data-reminder]").filter({ hasText: "Look at the moon" })
  const cancel = async () => {
    await moon.hover()
    await page.getByRole("button", { name: "Options for Look at the moon" }).click()
    await choose(page, menuFor(page, "Look at the moon"), "Cancel this reminder")
    await expect(moon).toHaveCount(0)
  }
  const cancelled = notice(page, "Reminder cancelled")
  const undo = async () => {
    await cancelled.getByRole("button", { name: "Undo" }).click()
    await expect(cancelled).toHaveCount(0)
  }
  await cancel()
  await undo()
  await expect(moon).toContainText("Saltmarsh")
  await cancel()
  await expect(cancelled).toBeVisible()
  await switchTo(page, "heron")
  await expect(cancelled, "it isn't offered in another character's threads").toHaveCount(0)

  await switchTo(page, "wren")
  await goTo(page, "Activity")
  await remind(page, "Look at the moon", "Saltmarsh")
  await goTo(page, "Projects")
  await row(page, "Saltmarsh").hover()
  await page.getByRole("main").getByRole("button", { name: "Options for Saltmarsh" }).click()
  await choose(page, menuFor(page, "Saltmarsh"), "Archive…")
  const asked = dialog(page, "Archive “Saltmarsh”?")
  await expect(asked).toContainText("Its reminder will still go off, outside the project.")
  await asked.getByRole("button", { name: "Archive", exact: true }).click()
  await goTo(page, "Activity")
  await expect(moon).toContainText("Saltmarsh")
  await cancel()
  await undo()
  await expect(moon).toBeVisible()
  await expect(moon).not.toContainText("Saltmarsh")
  await check()
})
