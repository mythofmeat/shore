import type { Locator, WebSocketRoute } from "@playwright/test"
import { INTERRUPTED_REPLY_NOTE } from "../../../src/engine/interrupted_note.ts"
import { expect, test } from "../fixtures.ts"
import {
  answerInstead,
  box,
  createCharacter,
  dialog,
  leaveSettings,
  mine,
  notice,
  openSettings,
  replies,
  saved,
  send,
  sendButton,
  settled,
  signIn,
  stopButton,
  watchPage,
  writing,
} from "./helpers.ts"

const PHONE = { width: 390, height: 844 }
const NARROWEST = { width: 280, height: 653 }
const DESKTOP = { width: 1440, height: 1000 }

const spill = (part: Locator) => part.evaluate((inside) => inside.scrollWidth - inside.clientWidth)

async function edges(part: Locator) {
  const place = await part.boundingBox()
  if (place === null) throw new Error("it is not on the page")
  return { left: place.x, right: place.x + place.width, top: place.y, bottom: place.y + place.height, ...place }
}

test("a reply keeps its place from its first words to its last", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "lumen")
  await send(page, "Answer once, then hold regenerations")
  const answered = replies(page, "lumen")
  for (const size of [DESKTOP, PHONE]) {
    await page.setViewportSize(size)
    const before = await edges(answered)
    await answered.getByRole("button", { name: "Answer again" }).click()
    await expect(writing(page).getByRole("button", { name: "Thinking" })).toBeVisible()
    const during = await edges(writing(page))
    expect(during.left).toBe(before.left)
    expect(during.top).toBe(before.top)
    await stopButton(page).click()
    await expect(writing(page)).toHaveCount(0)
    expect((await edges(answered)).top).toBe(before.top)
  }
  await check()
})

test("a model and its effort are chosen together, show at once and hold", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "ibis")
  await page.getByRole("button", { name: /claude-opus/ }).click()
  const picker = page.getByRole("dialog", { name: "Model" })
  await picker.getByRole("button", { name: "Low", exact: true }).click()
  await expect(page.getByRole("button", { name: /claude-opus.*Low/ })).toBeVisible()
  await picker.getByRole("option", { name: "fast-fixture" }).click()
  await expect(picker).toBeHidden()
  await expect(page.getByRole("button", { name: /^fast-fixture/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole("button", { name: /^fast-fixture/ })).toBeVisible()
  await send(page, "Which model is this?")
  await check()
})

test("an old chat log search shows the part each message it found is in, and the part can be left out of search", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "recovery")
  const reply = replies(page, "recovery").last()
  await expect(reply).toContainText("Found it with the chat log fixture.")
  await reply.getByRole("button", { name: /^chat_logs/ }).click()
  await reply.getByRole("button", { name: "Leave out of search part 0 of main" }).click()
  await reply.getByRole("button", { name: "Let search find part 0 of main" }).click()
  await expect(reply.getByRole("button", { name: "Leave out of search part 0 of main" })).toBeVisible()
  await check()
})

test("what a purge leaves behind is listed, with a way to each place", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "recovery")
  await page.getByRole("button", { name: /^Read what came before/ }).click()
  await expect(page.getByRole("status").filter({ hasText: "Earlier in this thread" })).toBeVisible()
  await page.getByRole("button", { name: "Purge this part…" }).click()
  const asked = dialog(page, "Purge this part of the thread?")
  await asked.getByRole("button", { name: "Purge", exact: true }).click()
  await expect(asked).toBeHidden()
  const left = dialog(page, /^Purged 1 message, but some traces are left/)
  await expect(left).toContainText("Later turns that read it, and may still mention it")
  await expect(left).toContainText("chat_logs looked up a purged message")
  await left.getByRole("button", { name: "Done" }).click()
  await expect(left).toBeHidden()
  await expect(page.getByRole("status").filter({ hasText: "Earlier in this thread" })).toHaveCount(0)
  await expect(replies(page, "recovery").last(), "it goes back to now").toContainText("Found it with")
  await expect(page.getByRole("button", { name: /^Read what came before/ })).toHaveCount(0)
  await check()
})

test("purging a message wipes its replies, and says so", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "Keep this")
  await send(page, "Forget this")
  const unwanted = mine(page).last()
  await unwanted.hover()
  await unwanted.getByRole("button", { name: "Delete…" }).click()
  const asked = dialog(page, "Delete this message?")
  await asked.getByRole("switch", { name: "Purge it everywhere" }).click()
  await asked.getByRole("button", { name: "Purge", exact: true }).click()
  await expect(notice(page, "Purged 2 messages and everything stored about them")).toBeVisible()
  await expect(mine(page)).toHaveCount(1)
  await expect(replies(page, "wren")).toHaveCount(1)
  await check()
})

test.describe("with a budget", () => {
  test.use({ calmBudget: true })

  test("what's used of it is asked for after a reply, and otherwise Shore is left alone", async ({ page }) => {
    const check = await watchPage(page)
    let asked = 0
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        if (String(payload).includes('"name":"usage"')) asked += 1
      }),
    )
    const asksOver = async () => {
      let seen = -1
      await expect
        .poll(
          () => {
            const unchanged = asked === seen
            seen = asked
            return unchanged
          },
          { intervals: [1000], message: "it should stop asking by itself" },
        )
        .toBe(true)
      return asked
    }
    await page.addInitScript("localStorage.setItem('shore.view.v1.usage', 'always')")
    await signIn(page)
    await createCharacter(page, "quiet")
    const before = await asksOver()
    expect(before).toBeGreaterThan(0)
    await expect(page.getByRole("link", { name: /^Used: / })).toBeVisible()
    await send(page, "A reply that spends something")
    await expect.poll(() => asked).toBeGreaterThan(before)
    await asksOver()
    await check()
  })
})

test("a sent video plays in the browser's own player, stays paused through the next reply, and keeps inside its column", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "gannet")
  await send(page, "send video fixture")
  const reply = replies(page, "gannet").filter({ has: page.locator("video") })
  const videos = reply.locator("video")
  await expect(videos).toHaveCount(2)
  const state = (video: Locator) =>
    video.evaluate((player: HTMLVideoElement) => ({
      ready: player.controls && player.muted,
      paused: player.paused,
      at: player.currentTime,
    }))
  const playing = async (video: Locator) => {
    const { ready, paused, at } = await state(video)
    return ready && !paused && at > 0
  }
  const insideColumn = async () => {
    const around = await edges(reply)
    for (const video of await videos.all()) {
      const { left, right, width, height } = await edges(video)
      expect(left).toBeGreaterThanOrEqual(around.left)
      expect(right).toBeLessThanOrEqual(around.right)
      expect(width, "the controls fit").toBeGreaterThanOrEqual(Math.min(240, around.width))
      expect(height).toBeGreaterThanOrEqual(135)
    }
  }
  const [square, strip] = [videos.nth(0), videos.nth(1)]
  for (const video of [square, strip]) await expect.poll(() => playing(video)).toBe(true)
  await insideColumn()

  await square.click({ position: { x: 120, y: 40 } })
  await expect.poll(async () => (await state(square)).paused).toBe(true)
  const { at } = await state(square)
  await send(page, "words after the video")
  expect(await state(square)).toEqual({ ready: true, paused: true, at })
  await expect.poll(() => playing(strip)).toBe(true)

  await page.setViewportSize(NARROWEST)
  await insideColumn()
  await page.setViewportSize({ width: 1440, height: 300 })
  await insideColumn()
  expect((await edges(square)).height).toBeLessThanOrEqual(210)
  await check()
})

test("a reply cut short by a restart says so and carries on at a click, at any text size and on the narrowest phone", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "stray")
  const note = page.getByRole("article", { name: "Note" }).filter({ hasText: INTERRUPTED_REPLY_NOTE })
  const offer = note.getByRole("button", { name: "Carry on with the reply" })
  const offered = async () => {
    await expect(offer).toBeEnabled()
    expect(await spill(note)).toBe(0)
    const [around, button] = [await edges(note), await edges(offer)]
    expect(button.left).toBeGreaterThanOrEqual(around.left)
    expect(button.right).toBeLessThanOrEqual(around.right)
  }
  await offered()
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')")
  await page.reload()
  await offered()
  await page.setViewportSize(NARROWEST)
  await offered()

  await offer.click()
  await expect(replies(page, "stray")).toContainText("Answer")
  await expect(replies(page, "stray")).toHaveCount(1)
  await expect(note).toBeVisible()
  await expect(offer).toHaveCount(0)
  await check()
})

test("a reply stays one message when the end of its stream comes late", async ({ page }) => {
  const check = await watchPage(page)
  let holding = false
  let late: (string | Buffer)[] | undefined
  let browser: WebSocketRoute | undefined
  let kept = 0
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    browser = socket
    const server = socket.connectToServer()
    server.onMessage((frame) => {
      const message = JSON.parse(frame.toString()) as { type?: unknown; role?: unknown; is_final?: unknown }
      if (holding && late === undefined && message.type === "stream_end" && message.is_final === true) late = []
      if (late !== undefined) {
        late.push(frame)
        return
      }
      socket.send(frame)
      if (message.type === "new_message" && message.role === "assistant") kept += 1
    })
  })
  await signIn(page)
  await createCharacter(page, "stray")
  const answered = replies(page, "stray")
  const answer = async (start: () => Promise<void>, text: string, count: number) => {
    holding = true
    const before = kept
    await start()
    await expect.poll(() => kept).toBe(before + 1)
    await expect.poll(() => late?.length ?? 0).toBeGreaterThan(0)
    const shownOnce = async () => {
      await expect(answered).toHaveCount(count)
      await expect(answered.last()).toContainText(text)
      await expect(writing(page)).toHaveCount(0)
      await expect(page.getByText(text, { exact: true })).toHaveCount(1)
    }
    await shownOnce()
    holding = false
    for (const frame of late?.splice(0) ?? []) browser?.send(frame)
    late = undefined
    await expect(sendButton(page)).toBeVisible()
    await shownOnce()
  }
  const ask = (text: string) => async () => {
    await box(page).fill(text)
    await box(page).press("Enter")
  }

  await answer(() => page.getByRole("button", { name: "Carry on with the reply" }).click(), "Answer 1: ", 1)
  await answer(ask("A plain question"), "Answer 2: A plain question", 2)
  await answer(ask("Run the tool loop fixture"), "Found both notes.", 3)
  await check()
})

test("a long line of code wraps, and selecting the code leaves the line numbers out", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "lumen")
  const code = `first\n\n  ${"word ".repeat(80)}end\n${"x".repeat(400)}\nlast`
  await send(page, `Some code:\n\n\`\`\`js\n${code}\n\`\`\``)
  const block = replies(page, "lumen").locator("pre")
  const lines = block.locator("[data-slot=code-block-line]")
  await expect(lines).toHaveCount(5)
  for (const size of [DESKTOP, PHONE]) {
    await page.setViewportSize(size)
    const heights = await lines.evaluateAll((every) => every.map((line) => line.getBoundingClientRect().height))
    const [one = 0, blank, words = 0, unbroken = 0, last] = heights
    expect([blank, last]).toEqual([one, one])
    expect(Math.min(words, unbroken)).toBeGreaterThan(one * 1.5)
    expect(await spill(block)).toBe(0)
  }
  const selected = await block.evaluate((pre) => {
    getSelection()?.selectAllChildren(pre)
    return getSelection()?.toString()
  })
  expect(selected).toBe(code)
  await check()
})

test("with pictures turned off, a reply's pictures are only named", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "send picture fixture")
  const reply = replies(page, "wren")
  await expect(reply.getByRole("img", { name: "lighthouse.png" })).toBeVisible()
  await saved(page, async () => {
    await openSettings(page, "Appearance")
    await page.getByRole("switch", { name: "Pictures", exact: true }).click()
    await leaveSettings(page)
  })
  await expect(reply).toContainText("lighthouse.png: hidden")
  await expect(reply.getByRole("img", { name: "lighthouse.png" })).toHaveCount(0)
  await check()
})

test("typing goes on in the message box while an edit is being saved", async ({ page }) => {
  const check = await watchPage(page)
  const { promise: answered, resolve: answer } = Promise.withResolvers<undefined>()
  await answerInstead(page, { edit: () => answered })
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "One")
  await box(page).press("ArrowUp")
  const edit = page.getByRole("textbox", { name: "Edit message" })
  await edit.fill("One and a half")
  await edit.press("ControlOrMeta+Enter")
  await box(page).focus()
  await page.keyboard.type("Sec")
  answer(undefined)
  await expect(edit).toHaveCount(0)
  await settled(page)
  await page.keyboard.type("ond")
  await expect(box(page)).toHaveValue("Second")
  await expect(mine(page)).toContainText("One and a half")
  await check()
})

test("two messages can be edited at once, and neither loses what's typed", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  for (const text of ["One", "Two"]) await send(page, text)
  const [first, second] = [mine(page).first(), mine(page).last()]
  const edit = page.getByRole("textbox", { name: "Edit message" })
  await first.hover()
  await first.getByRole("button", { name: "Edit" }).click()
  await edit.fill("One and a half")
  await box(page).focus()
  await box(page).press("ArrowUp")
  await expect(edit).toHaveCount(2)
  await edit.last().fill("Two and a half")
  await expect(edit.first()).toHaveValue("One and a half")
  await edit.last().press("ControlOrMeta+Enter")
  await expect(edit).toHaveCount(1)
  await expect(second).toContainText("Two and a half")
  await expect(edit).toHaveValue("One and a half")
  await edit.press("Escape")
  await expect(first).toContainText("One")
  await expect(edit).toHaveCount(0)
  await check()
})
