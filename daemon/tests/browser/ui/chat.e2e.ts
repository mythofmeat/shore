import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  createCharacter,
  createThread,
  dialog,
  mine,
  notice,
  replies,
  send,
  sendButton,
  signIn,
  stopButton,
  threadIn,
  threadRows,
  threads,
  title,
  watchPage,
  writing,
} from "./helpers.ts"

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
)

const typeOf = (frame: string | Buffer): unknown => {
  try {
    return (JSON.parse(frame.toString()) as { type?: unknown }).type
  } catch {
    return undefined
  }
}

const inStore = (page: Page, store: string, read: string) =>
  page.evaluate(
    `new Promise((resolve, reject) => {
      const open = indexedDB.open("shore-drafts")
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const rows = open.result.transaction("${store}").objectStore("${store}").getAll()
        rows.onsuccess = () => { open.result.close(); resolve(rows.result.${read}) }
      }
    })`,
  )

const unconfirmed = (page: Page) => inStore(page, "sending", "length")

test("sending empties the box at once, and answering again replaces the reply in place", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "lumen")
  await expect(box(page)).toBeFocused()
  await box(page).fill("Please hold this request")
  await box(page).press("Enter")
  await expect(mine(page)).toContainText("Please hold this request")
  await expect(box(page)).toHaveValue("")
  await expect(box(page)).toBeEditable()
  await expect(writing(page)).toHaveCount(1)
  await box(page).fill("A follow-up typed while waiting")
  await box(page).press("Enter")
  await expect(notice(page, "Wait for the reply to finish, or stop it first.")).toBeVisible()
  await expect(box(page)).toHaveValue("A follow-up typed while waiting")
  await stopButton(page).click()
  await expect(sendButton(page)).toBeVisible()
  await expect(box(page)).toHaveValue("A follow-up typed while waiting")
  await expect(mine(page)).toHaveCount(1)

  await box(page).fill("Answer once, then hold regenerations")
  await box(page).press("Enter")
  const answered = replies(page, "lumen")
  await expect(answered.last()).toContainText("Answer once, then hold regenerations")
  await expect(sendButton(page)).toBeVisible()
  await answered.last().getByRole("button", { name: "Answer again" }).click()
  await expect(writing(page)).toHaveCount(1)
  await expect(answered.filter({ hasText: "Answer once, then hold regenerations" })).toHaveCount(0)
  await stopButton(page).click()
  await expect(writing(page)).toHaveCount(0)
  await expect(answered).toHaveCount(1)
  await expect(answered).toContainText("Answer once, then hold regenerations")
  await check()
})

test("a message whose reply was stopped can be edited and then answered", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "lumen")
  await send(page, "A question answered first")
  await box(page).fill("Please hold this request")
  await box(page).press("Enter")
  await expect(writing(page)).toHaveCount(1)
  await stopButton(page).click()
  await expect(sendButton(page)).toBeVisible()
  const answered = replies(page, "lumen")
  await answered.hover()
  await expect(answered.getByRole("button", { name: "Answer again" })).toHaveCount(0)

  const last = mine(page).last()
  await last.getByRole("button", { name: "Edit", exact: true }).click()
  await expect(last.getByLabel("Edit message")).toBeFocused()
  await last.getByLabel("Edit message").fill("Edited after stopping")
  await last.getByRole("button", { name: "Save", exact: true }).click()
  await expect(last.getByLabel("Edit message")).toHaveCount(0)
  await expect(last).toContainText("Edited after stopping")
  await last.getByRole("button", { name: "Ask for a reply" }).click()
  await expect(answered.last()).toContainText("Edited after stopping")
  await expect(answered).toHaveCount(2)
  await expect(mine(page)).toHaveCount(2)
  await expect(last.getByRole("button", { name: "Ask for a reply" })).toHaveCount(0)
  await check()
})

test("answering again, stepping through answers and deleting take the reply's files with them", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "quill")
  const answered = replies(page, "quill")
  await send(page, "Run the workspace note fixture")
  await expect(answered).toContainText(/Before note-\d+ the notes were \[\]/)

  await answered.getByRole("button", { name: "Answer again" }).click()
  await expect(answered.getByRole("button", { name: "2 of 2" })).toBeVisible()
  await expect(answered).toContainText(/Before note-\d+ the notes were \[\]/)
  await answered.getByRole("button", { name: "Previous answer" }).click()
  await expect(notice(page, "Restored 2 workspace files")).toBeVisible()
  await expect(answered.getByRole("button", { name: "1 of 2" })).toBeVisible()

  await send(page, "Run the workspace note fixture again")
  await expect(answered.last()).toContainText(/the notes were \[reply-\d+\.md\]/)
  await answered.last().getByRole("button", { name: "More" }).click()
  await page.getByRole("menuitem", { name: "Delete…" }).click()
  await dialog(page, "Delete this message?").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(notice(page, "Restored 1 workspace file")).toBeVisible()
  await expect(answered).toHaveCount(1)
  await check()
})

test("reloading between sending and saving never loses a message or brings back a saved one", async ({ page }) => {
  const check = await watchPage(page)
  let holdSends = false
  let hideAcceptance = false
  let held = () => {}
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((frame) => {
      if (holdSends && typeOf(frame) === "message") held()
      else server.send(frame)
    })
    server.onMessage((frame) => {
      if (!hideAcceptance || typeOf(frame) !== "request_accepted") socket.send(frame)
    })
  })
  await signIn(page)
  await createCharacter(page, "wren")

  hideAcceptance = true
  await box(page).fill("Please hold this request after saving it")
  await box(page).press("Enter")
  await expect(mine(page)).toContainText("Please hold this request after saving it")
  await expect(box(page)).toHaveValue("")
  expect(await unconfirmed(page)).toBe(1)
  await page.reload()
  await expect.poll(() => unconfirmed(page)).toBe(0)
  await expect(box(page)).toHaveValue("")
  await expect(mine(page)).toHaveCount(1)
  await stopButton(page).click()
  await expect(sendButton(page)).toBeVisible()

  holdSends = true
  await page.getByLabel("Files to add").setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: PIXEL })
  await expect(page.getByRole("button", { name: "Remove pixel.png" })).toBeVisible()
  await box(page).fill("A message Shore never received")
  const { promise: sent, resolve } = Promise.withResolvers<void>()
  held = resolve
  await box(page).press("Enter")
  await sent
  await expect(box(page)).toHaveValue("")
  await expect(page.getByRole("button", { name: "Remove pixel.png" })).toHaveCount(0)
  holdSends = false
  await page.reload()
  await expect(box(page)).toHaveValue("A message Shore never received")
  await expect(page.getByRole("button", { name: "Remove pixel.png" })).toBeVisible()
  await expect(notice(page, /wren/)).toBeVisible()
  await expect(mine(page)).toHaveCount(1)
  expect(await unconfirmed(page)).toBe(0)

  await box(page).press("Enter")
  await expect(mine(page)).toHaveCount(2)
  await expect(mine(page).last()).toContainText("A message Shore never received")
  await expect(page.getByRole("button", { name: "Remove pixel.png" })).toHaveCount(0)
  await check()
})

test("a saved message isn't brought back when the thread changes mid-send and the reply fails", async ({ page }) => {
  const check = await watchPage(page)
  let holding = false
  let sent: string | undefined
  const held: (string | Buffer)[] = []
  const echoes: (string | Buffer)[] = []
  const rid = (frame: string | Buffer) => String((JSON.parse(frame.toString()) as { rid?: unknown }).rid)
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((frame) => {
      if (holding && typeOf(frame) === "message") {
        held.push(frame)
        sent = rid(frame)
        return
      }
      for (const waiting of held.splice(0)) server.send(waiting)
      server.send(frame)
    })
    server.onMessage((frame) => {
      if (sent !== undefined && typeOf(frame) === "new_message") {
        echoes.push(frame)
        return
      }
      socket.send(frame)
      if (typeOf(frame) === "request_finished" && rid(frame) === sent) {
        sent = undefined
        for (const echo of echoes.splice(0)) socket.send(echo)
      }
    })
  })
  await signIn(page)
  await createCharacter(page, "tern")
  await createThread(page, "side")

  await expect(box(page)).toBeFocused()
  holding = true
  await box(page).fill("Please fail this reply once it is saved")
  await box(page).press("Enter")
  await expect.poll(() => held.length).toBe(1)
  holding = false
  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")
  await expect(notice(page, "Fixture reply failure")).toBeVisible()
  await expect.poll(() => unconfirmed(page)).toBe(0)

  await threadIn(page, "side").click()
  await expect(title(page)).toHaveText("side")
  await expect(mine(page)).toHaveCount(2)
  await expect(mine(page).last()).toContainText("Please fail this reply once it is saved")
  await expect(box(page)).toHaveValue("")
  await check()
})

test("a message waits for the files that are still being read, and none of them is lost", async ({ page }) => {
  const check = await watchPage(page)
  await page.addInitScript(`
    const { readAsDataURL } = FileReader.prototype
    FileReader.prototype.readAsDataURL = function (file) { setTimeout(() => readAsDataURL.call(this, file), 800) }
  `)
  await signIn(page)
  await createCharacter(page, "wren")
  await box(page).fill("Look at these")
  const adding = page.getByLabel("Files to add")
  await adding.setInputFiles({ name: "first.png", mimeType: "image/png", buffer: PIXEL })
  await adding.setInputFiles({ name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("two") })
  await box(page).press("Enter")
  await expect(sendButton(page)).toBeDisabled()
  await expect(mine(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Remove first.png" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Remove second.txt" })).toBeVisible()
  await expect(sendButton(page)).toBeEnabled()
  await box(page).press("Enter")
  await expect(mine(page)).toContainText("Look at these")
  await expect(mine(page)).toContainText("second.txt")
  await expect(mine(page).getByRole("button", { name: "Open first.png" })).toBeVisible()
  await check()
})

test("a new thread's first message is kept when another thread is opened before it's sent", async ({ page }) => {
  const check = await watchPage(page)
  let pausing = false
  let paused = false
  let switches = 0
  const late: (() => void)[] = []
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((frame) => {
      if (pausing && (JSON.parse(frame.toString()) as { name?: unknown }).name === "switch_thread") {
        paused = true
        switches += 1
      }
      server.send(frame)
    })
    server.onMessage((frame) => {
      if (paused) late.push(() => socket.send(frame))
      else socket.send(frame)
    })
  })
  await signIn(page)
  await createCharacter(page, "wren")
  await createThread(page, "side")
  await threads(page).getByRole("link", { name: "New thread" }).click()
  await box(page).fill("Don't lose me")
  pausing = true
  await box(page).press("Enter")
  await expect.poll(() => switches).toBe(1)
  await threadIn(page, "side").click()
  await expect.poll(() => switches).toBe(2)
  paused = false
  pausing = false
  for (const arrive of late) arrive()
  await expect(notice(page, "Another thread opened before your message was sent.")).toBeVisible()
  await expect(title(page)).toHaveText("side")
  await expect(box(page)).toHaveValue("")
  const left = threadRows(page).filter({ has: page.getByRole("img", { name: "Unsent draft" }) })
  await title(page).hover()
  await expect(left).toHaveCount(1)
  await left.getByRole("link").click()
  await expect(box(page)).toHaveValue("Don't lose me")
  await expect(mine(page)).toHaveCount(0)
  await box(page).press("Enter")
  await expect(mine(page)).toContainText("Don't lose me")
  await check()
})
