import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  choose,
  createCharacter,
  dialog,
  leaveSettings,
  menuFor,
  mine,
  notice,
  openSettings,
  replies,
  row,
  send,
  signIn,
  threadNames,
  title,
  watchPage,
} from "./helpers.ts"

async function act(page: Page, name: string, item: string) {
  await page.getByRole("button", { name: `Options for ${name}` }).click()
  await choose(page, menuFor(page, name), item)
}

async function characterPage(page: Page, name: string) {
  await openSettings(page, "Characters")
  await row(page, name).getByRole("link").click()
  await expect(title(page)).toContainText(name)
}

test("who a character is can be changed, and what was typed is kept until it's saved or dropped", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await characterPage(page, "wren")
  const who = page.getByRole("textbox", { name: "Who wren is" })
  await who.fill("A patient gardener.")
  await page.getByRole("link", { name: "Characters", exact: true }).last().click()
  await row(page, "wren").getByRole("link").click()
  await expect(who, "it is still there after leaving the page").toHaveValue("A patient gardener.")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0)
  await who.fill("Something else")
  await page.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(who).toHaveValue("A patient gardener.")
  await page.reload()
  await expect(who).toHaveValue("A patient gardener.")
  await check()
})

test("what's typed while a prompt is being saved isn't lost", async ({ page }) => {
  const check = await watchPage(page)
  const { promise: arrived, resolve: arrive } = Promise.withResolvers<void>()
  const waiting: (() => void)[] = []
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((frame) => {
      const { name, args } = JSON.parse(frame.toString()) as { name?: string; args?: { content?: string } }
      if (name !== "character_prompt" || args?.content === undefined) {
        server.send(frame)
        return
      }
      waiting.push(() => server.send(frame))
      arrive()
    })
  })
  await signIn(page)
  await createCharacter(page, "wren")
  await characterPage(page, "wren")
  const who = page.getByRole("textbox", { name: "Who wren is" })
  const save = page.getByRole("button", { name: "Save", exact: true })
  await who.fill("A patient gardener.")
  await save.click()
  await arrived
  await who.pressSequentially(" She keeps bees.")
  for (const go of waiting.splice(0)) go()
  await expect(save).toBeEnabled()
  await expect(who).toHaveValue("A patient gardener. She keeps bees.")
  await save.click()
  await expect.poll(() => waiting.length).toBe(1)
  for (const go of waiting.splice(0)) go()
  await expect(save).toHaveCount(0)
  await page.reload()
  await expect(who).toHaveValue("A patient gardener. She keeps bees.")
  await check()
})

test("a character can be exported, deleted, and brought back from the file", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "heron")
  await createCharacter(page, "wren")
  await send(page, "Remember the lighthouse")
  await openSettings(page, "Export and import")
  const arriving = page.waitForEvent("download")
  await page.getByRole("button", { name: "Export wren" }).click()
  await page.getByRole("menuitem", { name: "Download" }).click()
  const file = await arriving
  expect(file.suggestedFilename()).toMatch(/^wren.*\.tar$/)
  const copy = await readFile(await file.path())

  await page.getByRole("link", { name: "Characters", exact: true }).click()
  await act(page, "wren", "Delete…")
  const asked = dialog(page, "Delete wren?")
  const remove = asked.getByRole("button", { name: "Delete wren", exact: true })
  await expect(remove).toBeDisabled()
  await asked.getByLabel("Type “wren” to confirm").fill("wren")
  await remove.click()
  await expect(notice(page, "Deleted wren")).toBeVisible()
  await expect(row(page, "wren")).toHaveCount(0)
  await expect(row(page, "heron")).toBeVisible()

  await page.getByRole("link", { name: "Export and import", exact: true }).click()
  await page.getByLabel("A character’s file").setInputFiles({
    name: "wren.tar",
    mimeType: "application/x-tar",
    buffer: copy,
  })
  await expect(notice(page, "Imported wren")).toBeVisible()
  await page.getByRole("link", { name: "Characters", exact: true }).click()
  await row(page, "wren").getByRole("link").click()
  await page.getByRole("link", { name: "Open threads" }).click()
  await expect(box(page)).toHaveAccessibleName("Message wren")
  await expect(mine(page)).toHaveText(/Remember the lighthouse/)
  await check()
})

test("a character can be exported to and imported from the machine Shore runs on", async ({ page }) => {
  const check = await watchPage(page)
  const folder = await mkdtemp(join(tmpdir(), "shore-export-test-"))
  const path = join(folder, "wren.shore.tar")
  try {
    await signIn(page)
    await createCharacter(page, "wren")
    await send(page, "Remember the lighthouse")
    await openSettings(page, "Characters")
    await act(page, "wren", "Delete…")
    const asked = dialog(page, "Delete wren?")
    await asked.getByLabel("Export to this path first (optional)").fill(path)
    await asked.getByLabel("Type “wren” to confirm").fill("wren")
    await asked.getByRole("button", { name: "Delete wren", exact: true }).click()
    await expect(notice(page, `Deleted wren. The export is at ${path}.`)).toBeVisible()
    expect((await stat(path)).size).toBeGreaterThan(0)
    await expect(page.locator("[data-page]")).toContainText("Nobody is here yet.")

    await page.getByRole("link", { name: "Export and import", exact: true }).click()
    await page.getByRole("button", { name: "Import", exact: true }).click()
    await page.getByRole("menuitem", { name: "From the machine Shore runs on…" }).click()
    const importing = dialog(page, "Import a character")
    await importing.getByLabel("File").fill(join(folder, "nothing-here.tar"))
    await importing.getByRole("button", { name: "Import", exact: true }).click()
    await expect(importing.getByRole("alert")).toBeVisible()
    await importing.getByLabel("File").fill(path)
    await importing.getByRole("button", { name: "Import", exact: true }).click()
    await expect(importing).toBeHidden()
    await expect(notice(page, "Imported wren")).toBeVisible()
    await page.getByRole("button", { name: "Export wren" }).click()
    await page.getByRole("menuitem", { name: "To the machine Shore runs on…" }).click()
    const again = join(folder, "again.shore.tar")
    await dialog(page, "Export wren").getByLabel("New file").fill(again)
    await dialog(page, "Export wren").getByRole("button", { name: "Export", exact: true }).click()
    await expect(notice(page, `Exported wren to ${again}`)).toBeVisible()
    expect((await stat(again)).size).toBeGreaterThan(0)
    await check()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("an upload can be cancelled, and a file that isn't a character is turned down", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await openSettings(page, "Export and import")
  await page.route("**/api/archives", () => undefined)
  const choosing = page.getByLabel("A character’s file")
  const file = { name: "notes.tar", mimeType: "application/x-tar", buffer: Buffer.from("not an archive") }
  await choosing.setInputFiles(file)
  await page.getByRole("button", { name: "Cancel the upload" }).click()
  await expect(page.getByRole("button", { name: "Import", exact: true })).toBeVisible()
  await expect(page.locator("[data-slot=toast]")).toHaveCount(0)
  await page.unroute("**/api/archives")
  const message = "Another export or import is running; try again after it finishes."
  await page.route("**/api/archives/*/import", (route) => route.fulfill({ status: 409, json: { message } }))
  await choosing.setInputFiles(file)
  await expect(notice(page, message)).toBeVisible()
  const left = page.getByRole("region", { name: "Not finished" }).getByRole("listitem")
  await expect(left).toContainText("notes.tar")
  await page.unroute("**/api/archives/*/import")
  await page.reload()
  await expect(left).toContainText("notes.tar")
  await choosing.setInputFiles(file)
  await expect(page.locator("[data-slot=toast]")).toBeVisible()
  await expect(page.getByRole("button", { name: "Import", exact: true, expanded: false })).toBeVisible()
  await check()
})

test("rolling a character back wipes everything since then", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "Something to take back")
  await expect(replies(page, "wren")).toHaveCount(1)
  await openSettings(page, "Characters")
  await act(page, "wren", "Roll back…")
  const asked = dialog(page, "Roll wren back?")
  const roll = asked.getByRole("button", { name: "Roll back", exact: true })
  await expect(roll).toBeDisabled()
  const anHourAgo = new Date(Date.now() - 3_600_000)
  const local = new Date(anHourAgo.getTime() - anHourAgo.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  await asked.getByLabel("Back to").fill(local)
  await roll.click()
  await expect(notice(page, "Purged 2 messages and everything stored about them")).toBeVisible()
  await leaveSettings(page)
  await expect(page.getByRole("log").getByRole("article")).toHaveCount(0)
  await expect(threadNames(page)).toHaveCount(1)
  await check()
})
