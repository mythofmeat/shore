import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  choose,
  createCharacter,
  dialog,
  leaveSettings,
  menuFor,
  notice,
  openSettings,
  row,
  send,
  signIn,
  threads,
  title,
  watchPage,
} from "./helpers.ts"

const settingsOf = async (page: Page, name: string) => {
  await openSettings(page, "Characters")
  await row(page, name).getByRole("link").click()
  await expect(title(page)).toContainText(name)
}

const askToDelete = async (page: Page, name: string, path = "") => {
  await page
    .getByRole("main")
    .getByRole("button", { name: `Options for ${name}` })
    .click()
  await choose(page, menuFor(page, name), "Delete…")
  const asked = dialog(page, `Delete ${name}?`)
  await asked.getByLabel("Export to this path first (optional)").fill(path)
  await asked.getByLabel(`Type “${name}” to confirm`).fill(name)
  await asked.getByRole("button", { name: `Delete ${name}`, exact: true }).click()
  return asked
}

test("v4 opens on the character last talked to, also when the address names nobody", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "avocet")
  await createCharacter(page, "heron")
  await send(page, "Good morning")
  for (const address of ["/v4", "/v4/c/nobody/t/main"]) {
    await page.goto(address)
    await expect(box(page), `from ${address}`).toHaveAccessibleName("Message heron")
    await expect(page).toHaveURL(/\/v4\/c\/heron\/t\/main$/)
  }
  await expect(notice(page, /nobody/)).toBeVisible()
  await page.goto("/v4/settings/characters")
  await leaveSettings(page)
  await expect(box(page)).toHaveAccessibleName("Message heron")
  await check()
})

test("another character's settings leave the open one open, and a deletion that fails says so", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "avocet")
  await createCharacter(page, "heron")
  await settingsOf(page, "avocet")
  await leaveSettings(page)
  await expect(box(page)).toHaveAccessibleName("Message heron")
  for (const name of ["avocet", "heron"]) {
    await settingsOf(page, name)
    const asked = await askToDelete(page, name, "/nowhere/at/all.shore.tar")
    await expect(asked.getByRole("alert")).not.toBeEmpty()
    await asked.getByRole("button", { name: "Cancel" }).click()
    await leaveSettings(page)
    await expect(box(page), "nothing else opened").toHaveAccessibleName("Message heron")
  }
  await settingsOf(page, "heron")
  await askToDelete(page, "heron")
  await expect(title(page)).toHaveText("Characters")
  await leaveSettings(page)
  await expect(box(page)).toHaveAccessibleName("Message avocet")

  await settingsOf(page, "avocet")
  await askToDelete(page, "avocet")
  await expect(notice(page, "Deleted avocet")).toBeVisible()
  await expect(page.locator("[data-page]")).toContainText("Nobody is here yet.")
  await leaveSettings(page)
  await expect(title(page), "with nobody left it starts over").toHaveText("Welcome to Shore")
  await expect(threads(page).getByRole("link", { name: "Projects" })).toHaveCount(0)
  await check()
})
