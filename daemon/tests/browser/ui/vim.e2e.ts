import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  createCharacter,
  leaveSettings,
  mine,
  openSettings,
  replies,
  sendButton,
  signIn,
  title,
  watchPage,
} from "./helpers.ts"

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

const vimBox = (page: Page) => box(page).and(page.locator("[contenteditable]"))

const savedDraft = (page: Page) =>
  page.evaluate(
    `new Promise((resolve, reject) => {
      const open = indexedDB.open("shore-drafts")
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const rows = open.result.transaction("drafts").objectStore("drafts").getAll()
        rows.onsuccess = () => { open.result.close(); resolve(rows.result.map((row) => row.text).join("|")) }
      }
    })`,
  )

const pastePicture = (page: Page, name: string) =>
  vimBox(page).evaluate(
    (content, [file, data]) => {
      const transfer = new DataTransfer()
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
      transfer.items.add(new File([bytes], file, { type: "image/png" }))
      content.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true, composed: true }),
      )
    },
    [name, PIXEL] as const,
  )

test("with Vim keys the box edits like Vim, keeps its draft, takes pasted pictures and sends from insert mode as chosen", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "vesper")
  await openSettings(page, "Keyboard")
  await page.getByRole("switch", { name: "Vim keys" }).click()
  await leaveSettings(page)
  const vim = vimBox(page)
  await expect(vim).toBeFocused()
  await page.keyboard.type("Ready? first line")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("second line")
  await expect(vim).toContainText("second line")
  await page.keyboard.press("Escape")
  await page.keyboard.type("dd")
  await expect(vim).toHaveText("Ready? first line")
  await page.keyboard.type("i")
  await page.keyboard.type("Note: ")
  await page.keyboard.press("Escape")
  await page.keyboard.press("Enter")
  await expect(vim).toHaveText("Note: Ready? first line")
  await expect(mine(page)).toHaveCount(0)

  await expect.poll(() => savedDraft(page)).toBe("Note: Ready? first line")
  await page.reload()
  await expect(vim).toHaveText("Note: Ready? first line")
  await pastePicture(page, "pasted.png")
  await expect(page.getByRole("button", { name: "Remove pasted.png" })).toBeVisible()
  await expect(vim).toHaveText("Note: Ready? first line")
  await expect(vim).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(mine(page)).toContainText("Note: Ready? first line")
  await expect(page.getByRole("button", { name: "Remove pasted.png" })).toHaveCount(0)
  await expect(vim.locator(".cm-placeholder")).toHaveText("Message vesper")
  await expect(sendButton(page)).toBeVisible()

  await openSettings(page, "Keyboard")
  await page.getByRole("switch", { name: "Enter sends" }).click()
  await leaveSettings(page)
  await expect(vim).toBeFocused()
  await page.keyboard.type("two")
  await page.keyboard.press("Enter")
  await page.keyboard.type("lines")
  await expect(vim.locator(".cm-line")).toHaveText(["two", "lines"])
  await expect(mine(page)).toHaveCount(1)
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(mine(page)).toHaveCount(2)
  await expect(mine(page).last()).toContainText(/two\s*lines/)

  await page.getByRole("link", { name: "New thread", exact: true }).click()
  await expect(title(page)).toHaveText("New thread")
  await expect(vim).toBeFocused()
  await page.keyboard.type("side")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(title(page)).toHaveText("side")
  await expect(replies(page, "vesper").last()).toContainText("side")
  await expect(vim).toBeFocused()
  await check()
})

test("with Vim keys Esc leaves insert mode, then goes to the messages, and Esc or typing comes back", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "vesper")
  await openSettings(page, "Keyboard")
  await page.getByRole("switch", { name: "Vim keys" }).click()
  await leaveSettings(page)
  const vim = vimBox(page)
  await expect(vim).toBeFocused()
  await page.keyboard.type("A question")
  await page.keyboard.press("Enter")
  await expect(replies(page, "vesper")).toHaveCount(1)
  await expect(sendButton(page)).toBeVisible()

  await page.keyboard.press("Escape")
  await expect(vim).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(replies(page, "vesper")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(vim).toBeFocused()
  await page.keyboard.type("iabc")
  await page.keyboard.press("Escape")
  await page.locator("[data-slot=message-scroller-viewport]").focus()
  await page.keyboard.type("def")
  await expect(vim, "typing elsewhere goes on where the cursor was").toHaveText("abcdef")
  await page.locator("[data-slot=message-scroller-viewport]").focus()
  await page.keyboard.press("ControlOrMeta+/")
  await page.keyboard.type("g")
  await expect(vim).toHaveText("abcdefg")
  await check()
})
