import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  anotherTab,
  answerInstead,
  box,
  createCharacter,
  createProject,
  choose,
  createThread,
  dialog,
  groupNames,
  goTo,
  groupByProject,
  menuFor,
  mine,
  moveToProject,
  replies,
  row,
  rowNames,
  search,
  send,
  signIn,
  startThreadIn,
  threadIn,
  threadMenu,
  threadNames,
  threadRows,
  threads,
  title,
  watchPage,
} from "./helpers.ts"

const news = (within: Locator) => within.getByRole("img", { name: "New" })
const group = (page: Page, name: string) =>
  threads(page)
    .locator("[data-sidebar=group]")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${name}`) }) })

test("archiving the open thread takes every tab on it to the latest of the others, and closes what was open there", async ({
  page,
  context,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "A message for main")
  await createThread(page, "side")
  await send(page, "A message for the side thread")

  const other = await context.newPage()
  await other.goto("/v4/c/wren/t/side")
  await expect(mine(other).last()).toContainText("A message for the side thread")
  await other.getByRole("button", { name: "Thread options" }).click()
  await other.getByRole("menuitem", { name: "Sum up…" }).click()
  await expect(dialog(other, "Sum up this thread")).toBeVisible()

  await page.bringToFront()
  await page.getByRole("button", { name: "Thread options" }).click()
  await page.getByRole("menuitem", { name: "Archive…" }).click()
  const asked = dialog(page, "Archive “side”?")
  await asked.getByRole("button", { name: "Archive", exact: true }).click()
  await expect(asked).toBeHidden()
  await expect(box(page)).toBeFocused()

  for (const tab of [page, other]) {
    await expect(title(tab)).toHaveText("main")
    await expect(tab).toHaveURL(/\/v4\/c\/wren\/t\/main$/)
    await expect(threadIn(tab, "side")).toHaveCount(0)
    await expect(dialog(tab, "Sum up this thread")).toHaveCount(0)
    await expect(mine(tab)).toContainText("A message for main")
  }

  await other.bringToFront()
  await send(other, "Typed after archiving")
  await expect(replies(page, "wren").last()).toContainText("Typed after archiving")
  await check()
})

test("a thread's menu renames, pins and archives it without opening it", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "plover")
  await createThread(page, "side")
  await send(page, "written in side")

  const menu = await threadMenu(page, "main")
  await expect(menu.getByRole("menuitem")).toHaveText([
    /^Rename…/,
    /^Pin/,
    /^Mark as waiting/,
    "Move to project",
    "Hide from sidebar",
    /^Archive…/,
  ])
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()

  await threadIn(page, "main").hover()
  await threads(page).getByRole("button", { name: "Options for main" }).click()
  await menuFor(page, "main").getByRole("menuitem", { name: "Rename…" }).click()
  const renaming = dialog(page, "Rename thread")
  await expect(renaming.getByLabel("Title")).toBeFocused()
  await renaming.getByRole("button", { name: "Write one for me" }).click()
  await expect(renaming).toContainText("Thread has no messages to generate a title from.")
  await renaming.getByLabel("Title").fill("Everyday")
  await renaming.getByRole("button", { name: "Save", exact: true }).click()
  await expect(renaming).toBeHidden()
  await expect(threadIn(page, "Everyday")).toBeVisible()
  await expect(title(page)).toHaveText("side")

  await (await threadMenu(page, "Everyday")).getByRole("menuitem", { name: "Pin" }).click()
  await expect(groupNames(page)).toHaveText(["Pinned", "Recent"])
  await expect(threadNames(page)).toHaveText(["Everyday", "side"])
  await expect(title(page)).toHaveText("side")

  await (await threadMenu(page, "side")).getByRole("menuitem", { name: "Archive…" }).click()
  await dialog(page, "Archive “side”?").getByRole("button", { name: "Archive", exact: true }).click()
  await expect(title(page)).toHaveText("Everyday")
  await expect(page).toHaveURL(/\/v4\/c\/plover\/t\/main$/)
  await expect(threadIn(page, "side")).toHaveCount(0)
  await send(page, "after the archive")

  await createThread(page, "later")
  await (await threadMenu(page, "Everyday")).getByRole("menuitem", { name: "Archive…" }).click()
  await dialog(page, "Archive “Everyday”?").getByRole("button", { name: "Archive", exact: true }).click()
  await expect(threadNames(page)).toHaveText(["later"])
  await expect(title(page)).toHaveText("later")

  await (await threadMenu(page, "later")).getByRole("menuitem", { name: "Rename…" }).click()
  await expect(renaming.getByLabel("Title")).toHaveValue("later")
  await renaming.getByRole("button", { name: "Write one for me" }).click()
  await expect(renaming).toBeHidden()
  await expect(title(page)).toHaveText(/^Now Answer \d+: later$/)
  await check()
})

test("Alt and the arrows follow the sidebar as it's shown, and by project a new message lights its thread, or its project when that is folded", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "marten")
  for (const name of ["first", "second", "third"]) await createThread(page, name)
  await expect(threadNames(page)).toHaveText(["third", "second", "first", "main"])
  await expect(groupNames(page)).toHaveText(["Recent"])

  await (await threadMenu(page, "first")).getByRole("menuitem", { name: "Pin" }).click()
  await expect(threadNames(page)).toHaveText(["first", "third", "second", "main"])
  await expect(groupNames(page)).toHaveText(["Pinned", "Recent"])

  await createProject(page, "Stories")
  for (const name of ["first", "second"]) await moveToProject(page, name, "Stories")
  await expect(threadNames(page), "moving them leaves them where they were").toHaveText([
    "first",
    "third",
    "second",
    "main",
  ])

  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(title(page), "down from the bottom is the top").toHaveText("first")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(title(page)).toHaveText("third")

  await groupByProject(page)
  await expect(groupNames(page)).toHaveText(["No project", "Stories"])
  await expect(threadNames(page)).toHaveText(["third", "main", "second", "first"])
  await page.reload()
  await expect(threadNames(page)).toHaveText(["third", "main", "second", "first"])
  await expect(title(page)).toHaveText("third")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(title(page)).toHaveText("main")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(title(page), "on into the next project").toHaveText("second")
  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")

  const stories = threads(page).getByRole("button", { name: /^Stories/ })
  await expect(news(threadIn(page, "second"))).toHaveCount(0)
  await anotherTab(page, "/v4/c/marten/t/second", "written from another tab")
  await expect(news(threadIn(page, "second")), "the thread says it has something new").toBeAttached()
  await expect(news(stories)).toHaveCount(0)
  await expect(threadNames(page), "and its project comes first").toHaveText(["second", "first", "third", "main"])
  await stories.click()
  await expect(threadNames(page)).toHaveText(["third", "main"])
  await expect(news(stories), "the folded project says so for it").toBeAttached()
  await expect(threadRows(page)).toHaveCount(2)
  await check()
})

test("Back goes to the thread before and Forward comes back, and the tab names the thread and character", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await expect(page).toHaveTitle("main · wren")
  await createThread(page, "notes")
  await expect(page).toHaveTitle("notes · wren")
  await expect(page).toHaveURL(/\/v4\/c\/wren\/t\/notes$/)
  await page.goBack()
  await expect(title(page), "the page the thread was started from was replaced by it").toHaveText("main")
  await expect(page).toHaveTitle("main · wren")
  await page.goForward()
  await expect(title(page)).toHaveText("notes")
  await page.goBack()
  await expect(title(page)).toHaveText("main")
  await page.goForward()
  await page.goBack()
  await expect(
    title(page),
    "Back before the thread Forward asked for has come still ends on the one before",
  ).toHaveText("main")
  await expect(page).toHaveURL(/\/v4\/c\/wren\/t\/main$/)
  await expect(page).toHaveTitle("main · wren")
  await check()
})

test("a thread a reminder started waits at the top of the sidebar, read or not, until it's done or answered", async ({
  page,
}) => {
  test.setTimeout(90_000)
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "sedge")
  await createProject(page, "Beans")
  const waiting = group(page, "Waiting for you")
  const remind = async (note: string) => {
    await goTo(page, "Activity")
    await page.getByRole("button", { name: "New reminder", exact: true }).click()
    const asked = dialog(page, "New reminder")
    await asked.getByLabel("Note").fill(note)
    await asked.getByLabel("Project").click()
    await page.getByRole("option", { name: "Beans" }).click()
    const soon = new Date(Date.now() + 3000)
    const local = new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000)
    await asked.getByLabel("When").fill(local.toISOString().slice(0, 19))
    await asked.getByRole("button", { name: "Set it", exact: true }).click()
    await expect(asked).toBeHidden()
    await expect(waiting.locator("[data-thread]")).toHaveCount(1, { timeout: 25_000 })
    await expect(waiting.getByRole("link")).toContainText("Beans")
    await expect(news(waiting.getByRole("link"))).toBeVisible()
  }
  await remind("water the beans")
  await waiting.getByRole("link").click()
  await expect(replies(page, "sedge").last()).toContainText("water the beans")
  await expect(page.getByRole("article", { name: "Reminder" })).toContainText("water the beans")
  await expect(news(waiting), "it has been read").toHaveCount(0)
  await expect(waiting.getByRole("link"), "and still waits").toHaveAttribute("aria-current", "page")
  await waiting.getByRole("link").hover()
  await waiting.getByRole("button", { name: "Done" }).click()
  await expect(waiting).toHaveCount(0)
  await page.reload()
  await expect(threadRows(page).first()).toBeVisible()
  await expect(waiting, "Shore keeps that it's done").toHaveCount(0)

  await remind("pick the beans")
  await waiting.getByRole("link").click()
  await send(page, "already picked")
  await expect(waiting, "an answer ends the wait").toHaveCount(0)
  await check()
})

test("a thread marked as waiting says so wherever it's listed, until it's answered or done", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "teal")
  await createProject(page, "Tides")
  await startThreadIn(page, "Tides", "later")
  const waiting = group(page, "Waiting for you")
  const mark = (within: Locator) => within.getByRole("img", { name: "Waiting for you" })
  await expect(waiting).toHaveCount(0)
  await page.getByRole("button", { name: "Thread options" }).click()
  await page.getByRole("menuitem", { name: "Mark as waiting" }).click()
  await expect(waiting.getByRole("link")).toContainText("later")
  await expect(mark(waiting.getByRole("link")), "the heading says it already").toHaveCount(0)
  await goTo(page, "Projects")
  await expect(row(page, "Tides")).toContainText("1 waiting for you")
  await row(page, "Tides").getByRole("link").click()
  await title(page).hover()
  await expect(mark(row(page, "later"))).toBeVisible()
  await (await threadMenu(page, "later")).getByRole("menuitem", { name: "Pin" }).click()
  await title(page).hover()
  await expect(mark(threadIn(page, "later")), "so does a pinned one").toBeVisible()
  await (await threadMenu(page, "later")).getByRole("menuitem", { name: "Unpin" }).click()

  await createThread(page, "elsewhere")
  await page.reload()
  await expect(waiting.getByRole("link"), "Shore keeps it").toContainText("later")
  await waiting.getByRole("link").click()
  await expect(title(page)).toHaveText("later")
  await expect(waiting.getByRole("link"), "opening it isn't answering it").toHaveAttribute("aria-current", "page")
  await send(page, "here is my answer")
  await expect(waiting, "an answer ends the wait").toHaveCount(0)

  await (await threadMenu(page, "later")).getByRole("menuitem", { name: "Mark as waiting" }).click()
  await groupByProject(page)
  await box(page).hover()
  await expect(mark(threadIn(page, "later"))).toBeVisible()
  await group(page, "Tides")
    .getByRole("button", { name: /^Tides/ })
    .first()
    .click()
  await expect(threadIn(page, "later")).toHaveCount(0)
  await expect(mark(group(page, "Tides")), "its folded project says so for it").toBeVisible()
  await check()
})

test("sections fold and stay folded, and a hidden thread leaves the sidebar and comes back from Hidden", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "dunlin")
  for (const name of ["tide", "road", "tap"]) await createThread(page, name)
  await (await threadMenu(page, "road")).getByRole("menuitem", { name: "Mark as waiting" }).click()
  await expect(groupNames(page)).toHaveText(["Waiting for you", "Recent"])
  await expect(threadNames(page)).toHaveText(["road", "tap", "tide", "main"])
  const heading = (name: string) => threads(page).getByRole("button", { name: new RegExp(`^${name}`) })
  await heading("Recent").click()
  await expect(threadNames(page)).toHaveText(["road"])
  await heading("Waiting for you").click()
  await expect(threadNames(page)).toHaveCount(0)
  await page.reload()
  await expect(heading("Recent"), "they stay folded").toHaveAttribute("aria-expanded", "false")
  await expect(threadNames(page)).toHaveCount(0)
  await heading("Waiting for you").click()
  await heading("Recent").click()
  await expect(threadNames(page)).toHaveText(["road", "tap", "tide", "main"])

  await page.getByRole("button", { name: "Thread options" }).click()
  await page.getByRole("menuitem", { name: "Hide from sidebar" }).click()
  await expect(threadNames(page), "the open thread can be hidden too").toHaveText(["road", "tide", "main"])
  await expect(title(page), "and stays open").toHaveText("tap")
  await send(page, "still dripping")
  await expect(threadNames(page), "a new message doesn't bring it back").toHaveText(["road", "tide", "main"])
  await goTo(page, "Hidden")
  await expect(rowNames(page)).toHaveText(["tap"])
  await row(page, "tap").hover()
  await page.getByRole("button", { name: "Show tap again" }).click()
  await expect(page.getByText("No thread is hidden.")).toBeVisible()
  await expect(threads(page).getByRole("link", { name: /^Hidden/ })).toHaveCount(0)
  await expect(threadIn(page, "tap")).toHaveCount(1)
  await check()
})

test("another character's new messages light the character's name and count in the tab's title, and search goes back and forth", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "kestrel")
  await createThread(page, "quiet")
  await createCharacter(page, "wren")
  await expect(page).toHaveTitle("main · wren")
  const switcher = threads(page).getByRole("button", { name: /^wren|^kestrel/ })
  await expect(news(switcher)).toHaveCount(0)
  await anotherTab(page, "/v4/c/kestrel/t/main", "written from another tab")
  await expect(news(switcher)).toBeVisible()
  await expect(page).toHaveTitle("(1) main · wren")
  await switcher.click()
  await expect(news(page.getByRole("menuitem", { name: /kestrel/ }))).toBeVisible()
  await page.keyboard.press("Escape")

  const first = page.getByRole("option").first()
  await page.keyboard.press("ControlOrMeta+k")
  await expect(first).toHaveText(/^quiet.*kestrel/)
  await page.keyboard.press("Enter")
  await expect(title(page)).toHaveText("quiet")
  await expect(page).toHaveURL(/\/v4\/c\/kestrel\/t\/quiet$/)
  await expect(page).toHaveTitle("(1) quiet · kestrel")
  await expect(news(switcher), "the new message is the open character's own now").toHaveCount(0)
  await expect(news(threadIn(page, "main"))).toBeVisible()
  await page.keyboard.press("ControlOrMeta+k")
  await expect(first).toHaveText(/^main.*wren/)
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/v4\/c\/wren\/t\/main$/)
  await expect(news(switcher)).toBeVisible()
  await check()
})

test("the sidebar counts archived threads and leads to them, and a new message can't reach one", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "finch")
  await createThread(page, "gone")
  await choose(page, await threadMenu(page, "gone"), "Archive…")
  await dialog(page, "Archive “gone”?").getByRole("button", { name: "Archive", exact: true }).click()
  await expect(threads(page).getByRole("listitem").filter({ hasText: "Archived" })).toContainText("1")
  await goTo(page, "Archived")
  await expect(rowNames(page, "Threads")).toHaveText(["gone"])
  await row(page, "gone").getByRole("link").click()
  await expect(title(page)).toHaveText("gone")
  await expect(box(page)).toHaveCount(0)
  await expect(page.getByText("This thread is archived, so you can only read it.")).toBeVisible()
  await page.getByRole("button", { name: "Bring it back" }).click()
  await expect(box(page)).toBeVisible()
  await expect(threadIn(page, "gone")).toBeVisible()
  await send(page, "and it goes on")
  await check()
})

test("a new thread's model is chosen before its first message, and it's named from that message", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  const model = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) })
  const start = () => page.getByRole("link", { name: "New thread", exact: true }).click()
  await start()
  await expect(title(page)).toHaveText("New thread")
  await expect(box(page)).toBeFocused()
  await model("claude-opus-4-8").click()
  await page.getByRole("option", { name: "fast-fixture" }).click()
  await expect(model("fast-fixture")).toBeVisible()
  await box(page).fill("Could you sort the lighthouse photos?")
  await box(page).press("Enter")
  await expect(replies(page, "wren").last()).toContainText("Could you sort the lighthouse photos?")
  await expect(page).toHaveURL(/\/v4\/c\/wren\/t\/could-you-sort-the-lighthouse$/)
  await expect(title(page)).toHaveText("Sorting the lighthouse photos")
  await expect(model("fast-fixture")).toBeVisible()
  await expect(threadIn(page, "Sorting the lighthouse photos")).toBeVisible()
  await start()
  await expect(box(page)).toHaveValue("")
  await expect(model("claude-opus-4-8"), "the next one starts from the usual model again").toBeVisible()
  await check()
})

test("in a short window the sidebar and the chat scroll by themselves, and the window never moves", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "ada")
  for (const name of ["one", "two", "three", "four", "five", "six"]) await createThread(page, name)
  await page.setViewportSize({ width: 1280, height: 420 })
  const list = threads(page).locator("[data-slot=sidebar-content]")
  const chat = page.locator("[data-slot=message-scroller-viewport]")
  expect(await list.evaluate((part) => part.scrollHeight > part.clientHeight), "there's more than fits").toBe(true)
  const window = () => page.evaluate(() => [document.documentElement.scrollHeight, innerHeight, scrollX, scrollY])
  for (const over of [list, chat]) {
    await over.hover()
    for (let turn = 0; turn < 12; turn += 1) await page.mouse.wheel(0, 400)
    await expect.poll(window).toEqual([420, 420, 0, 0])
  }
  expect(await list.evaluate((part) => part.scrollTop)).toBeGreaterThan(0)
  await page.evaluate(() => document.documentElement.scrollTo(0, 500))
  expect(await window(), "nor can anything scroll it on purpose").toEqual([420, 420, 0, 0])
  await check()
})

test.describe("on a touch screen", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })

  test("holding a thread's row opens its menu, and the chat leaves the keyboard down", async ({ page }) => {
    const check = await watchPage(page)
    await page.goto("/v4")
    await signIn(page)
    await search(page, "New character")
    await page.getByRole("option").first().tap()
    const asked = dialog(page, "New character")
    await asked.getByLabel("Name").fill("plover")
    await asked.getByRole("button", { name: "Create", exact: true }).tap()
    await expect(box(page)).toBeVisible()
    await expect(box(page)).not.toBeFocused()
    await page.getByRole("button", { name: "Show the sidebar" }).tap()
    const main = threadIn(page, "main")
    await expect(main).toBeVisible()
    await expect.poll(async () => (await threads(page).boundingBox())?.x, "it has slid in").toBe(0)
    const { x = 0, y = 0 } = (await main.boundingBox()) ?? {}
    const touch = await page.context().newCDPSession(page)
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + 20, y: y + 10 }] })
    await expect(menuFor(page, "main")).toBeVisible()
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await menuFor(page, "main").getByRole("menuitem", { name: "Pin" }).tap()
    await expect(groupNames(page)).toHaveText(["Pinned"])
    await expect(dialog(page, "Sidebar"), "letting go isn't a tap on the thread").toHaveAttribute("data-open")
    await check()
  })
})

test("a pinned thread hidden by mistake is pinned again, and a hidden one still shows there's something new", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "dunlin")
  await createThread(page, "tap")
  await choose(page, await threadMenu(page, "tap"), "Pin")
  await expect(groupNames(page)).toHaveText(["Pinned", "Recent"])
  await choose(page, await threadMenu(page, "tap"), "Hide from sidebar")
  await expect(threadNames(page)).toHaveText(["main"])
  const hidden = page.locator("[data-slot=toast]").filter({ hasText: "“tap” is now under Hidden" })
  await hidden.getByRole("button", { name: "Undo" }).click()
  await expect(groupNames(page)).toHaveText(["Pinned", "Recent"])
  await expect(threadNames(page)).toHaveText(["tap", "main"])

  await choose(page, await threadMenu(page, "tap"), "Hide from sidebar")
  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")
  const place = threads(page).getByRole("listitem").filter({ hasText: "Hidden" })
  await expect(news(place)).toHaveCount(0)
  await anotherTab(page, "/v4/c/dunlin/t/tap", "still dripping")
  await expect(news(place)).toBeVisible()
  await expect(page).toHaveTitle("(1) main · dunlin")
  await goTo(page, "Hidden")
  await expect(news(row(page, "tap"))).toBeVisible()
  await check()
})

test("an answer that fails after its dialog was closed is still told about", async ({ page }) => {
  const check = await watchPage(page)
  const { promise: closed, resolve: close } = Promise.withResolvers<void>()
  await answerInstead(page, {
    thread_label: async ({ auto }) => {
      if (auto !== true) return
      await closed
      throw new Error("No model could write one.")
    },
  })
  await signIn(page)
  await createCharacter(page, "dunlin")
  await choose(page, await threadMenu(page, "main"), "Rename…")
  const asked = dialog(page, "Rename thread")
  await asked.getByRole("button", { name: "Write one for me" }).click()
  await page.keyboard.press("Escape")
  await expect(asked).toHaveCount(0)
  close()
  await expect(page.locator("[data-slot=toast]")).toContainText("No model could write one.")
  await check()
})
