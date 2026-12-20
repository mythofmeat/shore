import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures.ts"
import {
  box,
  choose,
  createCharacter,
  createProject,
  dialog,
  goTo,
  groupByProject,
  groupNames,
  menuFor,
  mine,
  notice,
  row,
  rowNames,
  saved,
  send,
  sendButton,
  signIn,
  startThreadIn,
  stopButton,
  threadIn,
  threadNames,
  threads,
  title,
  watchPage,
} from "./helpers.ts"

const options = async (page: Page, name: string, ...items: (string | RegExp)[]) => {
  await page
    .getByRole("main")
    .getByRole("button", { name: `Options for ${name}` })
    .click()
  await choose(page, menuFor(page, name), ...items)
}

const working = (page: Page, name: string) => threadIn(page, name).getByRole("status", { name: "Working" })

test("projects are filed into folders on their page, and a folder is renamed or removed there", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  for (const name of ["Saltmarsh", "Cyrodiil", "Homepage"]) await createProject(page, name)
  await goTo(page, "Projects")
  await expect(rowNames(page), "the latest first").toHaveText(["Homepage", "Cyrodiil", "Saltmarsh"])
  await row(page, "Saltmarsh").hover()
  await options(page, "Saltmarsh", /folder/, "New folder…")
  const folder = dialog(page, "Put “Saltmarsh” in a new folder")
  await folder.getByLabel("Name").fill("rp")
  await folder.getByRole("button", { name: "Move", exact: true }).click()
  await expect(rowNames(page, "rp")).toHaveText(["Saltmarsh"])
  await row(page, "Cyrodiil").hover()
  await options(page, "Cyrodiil", /folder/, "rp")
  await expect(rowNames(page, "rp")).toHaveText(["Cyrodiil", "Saltmarsh"])
  await expect(rowNames(page)).toHaveText(["Homepage", "Cyrodiil", "Saltmarsh"])

  await options(page, "rp", "Rename folder…")
  const rename = dialog(page, "Rename folder")
  await rename.getByLabel("Name").fill("Roleplay")
  await rename.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(rowNames(page, "Roleplay")).toHaveText(["Cyrodiil", "Saltmarsh"])
  await page.reload()
  await expect(rowNames(page, "Roleplay"), "Shore keeps it").toHaveText(["Cyrodiil", "Saltmarsh"])
  await options(page, "Roleplay", "Remove folder")
  const gone = notice(page, "The folder “Roleplay” is gone")
  await expect(gone).toBeVisible()
  await expect(rowNames(page)).toHaveText(["Homepage", "Cyrodiil", "Saltmarsh"])
  await gone.getByRole("button", { name: "Undo" }).click()
  await expect(rowNames(page, "Roleplay")).toHaveText(["Cyrodiil", "Saltmarsh"])

  await options(page, "Saltmarsh", "Archive…")
  await dialog(page, "Archive “Saltmarsh”?").getByRole("button", { name: "Archive", exact: true }).click()
  await expect(rowNames(page, "Roleplay")).toHaveText(["Cyrodiil"])
  await expect(gone).toHaveCount(0)
  await options(page, "Roleplay", "Remove folder")
  await gone.getByRole("button", { name: "Undo" }).click()
  await expect(rowNames(page, "Roleplay")).toHaveText(["Cyrodiil"])
  await page.getByRole("link", { name: "1 archived project" }).click()
  await row(page, "Saltmarsh").hover()
  await page.getByRole("button", { name: "Bring back Saltmarsh" }).click()
  await goTo(page, "Projects")
  await expect(rowNames(page, "Roleplay"), "an archived one is back in it too").toHaveText(["Cyrodiil", "Saltmarsh"])
  await check()
})

test("saving a project's new name keeps what was changed about it elsewhere meanwhile", async ({ page }) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  await options(page, "Saltmarsh", "Edit…")
  const editing = dialog(page, "Edit project")
  await editing.getByLabel("Name", { exact: true }).fill("The saltmarsh")

  const other = await page.context().newPage()
  await other.goto(page.url())
  await options(other, "Saltmarsh", "Edit…")
  const there = dialog(other, "Edit project")
  await there.getByLabel("Instructions (optional)").fill("Mind the tide tables.")
  await there.getByRole("button", { name: "Save" }).click()
  await expect(there).toBeHidden()
  await other.close()

  await editing.getByRole("button", { name: "Save" }).click()
  await expect(title(page)).toHaveText("The saltmarsh")
  await expect(page.getByRole("main")).toContainText("Mind the tide tables.")
  await check()
})

test("choosing threads ends when they or their project are archived, and starts afresh when they're back", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  for (const name of ["the tide is out", "the road north"]) await startThreadIn(page, "Saltmarsh", name)
  const ticks = page.getByRole("checkbox")
  const open = async () => {
    await goTo(page, "Projects")
    await row(page, "Saltmarsh").getByRole("link").click()
    await expect(title(page)).toHaveText("Saltmarsh")
  }
  await open()
  await page.getByRole("button", { name: "Select threads" }).click()
  await page.getByRole("checkbox", { name: "the road north" }).click()

  await threadIn(page, "main").focus()
  await page.keyboard.press("Alt+a")
  await expect(dialog(page, "Archive “main”?"), "in the sidebar it's about the row that's focused").toBeVisible()
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: "Archive 1 thread…" }).click()
  await dialog(page, "Archive “the road north”?").getByRole("button", { name: "Archive", exact: true }).click()
  await expect(ticks).toHaveCount(0)
  await goTo(page, "Archived")
  await row(page, "the road north").hover()
  await page.getByRole("button", { name: "Bring back the road north" }).click()
  await open()
  await expect(rowNames(page, "Threads")).toHaveText(["the road north", "the tide is out"])
  await expect(ticks).toHaveCount(0)

  await page.getByRole("button", { name: "Select threads" }).click()
  await page.getByRole("checkbox", { name: "Select all" }).click()
  await options(page, "Saltmarsh", "Archive…")
  await dialog(page, "Archive “Saltmarsh”?").getByRole("button", { name: "Archive", exact: true }).click()
  await expect(page.getByRole("button", { name: "Bring back", exact: true })).toBeVisible()
  await expect(ticks).toHaveCount(0)
  await page.getByRole("button", { name: "Bring back", exact: true }).click()
  await expect(page.getByRole("button", { name: "Select threads" })).toBeVisible()
  await expect(ticks).toHaveCount(0)
  await check()
})

test("archiving a project takes its threads along, and bringing it back returns them with all they said", async ({
  page,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "good morning")
  await createProject(page, "Saltmarsh")
  await startThreadIn(page, "Saltmarsh", "the tide is out")
  await startThreadIn(page, "Saltmarsh", "the road north")
  await expect(threadNames(page)).toHaveText(["the road north", "the tide is out", "main"])
  await page.getByRole("main").getByRole("link", { name: "Saltmarsh" }).click()
  await expect(title(page)).toHaveText("Saltmarsh")
  await options(page, "Saltmarsh", "Archive…")
  const asked = dialog(page, "Archive “Saltmarsh”?")
  await expect(asked).toContainText("It and its 2 threads move out of the sidebar to Archived.")
  await asked.getByRole("button", { name: "Archive", exact: true }).click()
  await expect(threadNames(page), "none of its threads is left in the sidebar").toHaveText(["main"])
  await threadIn(page, "main").click()
  await expect(title(page)).toHaveText("main")
  await expect(mine(page)).toContainText("good morning")

  await goTo(page, "Archived")
  await expect(row(page, "Saltmarsh")).toContainText("2 threads")
  await expect(rowNames(page, "Threads"), "its threads are inside it").toHaveCount(0)
  await row(page, "Saltmarsh").getByRole("link").click()
  await expect(title(page)).toHaveText("Saltmarsh")
  await expect(rowNames(page, "Threads")).toHaveText(["the road north", "the tide is out"])
  await page.getByRole("button", { name: "Bring back", exact: true }).click()
  await expect(threadNames(page), "where they were").toHaveText(["the road north", "the tide is out", "main"])
  await threadIn(page, "the road north").click()
  await expect(title(page)).toHaveText("the road north")
  await expect(mine(page)).toContainText("the road north")
  await send(page, "and so it goes on")
  await check()
})

test.describe("a project with many wakes", () => {
  test.use({ wakeSeed: true })

  test("has its threads ticked and archived together, and leads to its quiet wakes on Activity", async ({ page }) => {
    const check = await watchPage(page)
    await signIn(page)
    await createCharacter(page, "willow")
    await goTo(page, "Projects")
    await row(page, "Garden").getByRole("link").click()
    await expect(title(page)).toHaveText("Garden")
    const inside = rowNames(page, "Threads")
    await expect(inside).toHaveText(["Broad beans", "Bed three is dry", "The compost heap", "Slugs", "Seed order"])
    await page.getByRole("button", { name: "Select threads" }).click()
    await page.getByRole("checkbox", { name: "Slugs" }).click()
    await page.getByText("The compost heap", { exact: true }).last().click()
    await expect(page.getByRole("checkbox", { checked: true }), "a click on the name ticks it too").toHaveCount(2)
    await page.getByRole("button", { name: "Archive 2 threads…" }).click()
    await dialog(page, "Archive 2 threads?").getByRole("button", { name: "Archive", exact: true }).click()
    await expect(inside).toHaveText(["Broad beans", "Bed three is dry", "Seed order"])
    await expect(page.getByRole("checkbox"), "that's the end of choosing").toHaveCount(0)
    await expect(threads(page).getByRole("listitem").filter({ hasText: "Archived" })).toContainText("3")

    await page.getByRole("link", { name: "33 quiet wakes" }).click()
    await expect(title(page)).toHaveText("Activity")
    await expect(page).toHaveURL(/project=garden/)
    const rows = page.locator("[data-page] [data-slot=row]")
    const shown = await rows.count()
    expect(shown).toBeGreaterThan(20)
    await page.getByRole("button", { name: "Show older" }).click()
    await expect.poll(() => rows.count()).toBeGreaterThan(shown)
    await expect(page.getByRole("button", { name: "Show older" })).toHaveCount(0)
    await page.getByRole("button", { name: "New reminder" }).click()
    const reminder = dialog(page, "New reminder")
    await expect(reminder.getByLabel("Project")).toContainText("Garden")
    await page.keyboard.press("Escape")
    await row(page, "Bed three is dry").first().getByRole("link").click()
    await expect(title(page)).toHaveText("Bed three is dry")

    await goTo(page, "Projects")
    await row(page, "Garden").hover()
    await options(page, "Garden", "Archive…")
    await dialog(page, "Archive “Garden”?").getByRole("button", { name: "Archive", exact: true }).click()
    await page.goBack()
    await page.goBack()
    await expect(page).toHaveURL(/project=garden/)
    await expect(page.getByRole("combobox", { name: "Project" })).toContainText("Garden")
    await page.getByRole("button", { name: "New reminder" }).click()
    await expect(reminder.getByLabel("Project"), "an archived project can't have new ones").toContainText("No project")
    await page.keyboard.press("Escape")
    await check()
  })
})

test("threads are one list, or under their projects, and either way it's the same in another browser", async ({
  page,
  browser,
  baseURL,
}) => {
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  await startThreadIn(page, "Saltmarsh", "the tide is out")
  await startThreadIn(page, "Saltmarsh", "the road north")
  await expect(groupNames(page)).toHaveText(["Recent"])
  await expect(threadIn(page, "the tide is out"), "a thread in a project says which").toContainText("Saltmarsh")
  await groupByProject(page)
  await expect(groupNames(page)).toHaveText(["Saltmarsh", "No project"])
  await expect(threadNames(page)).toHaveText(["the road north", "the tide is out", "main"])
  const heading = (where: Page) => threads(where).getByRole("button", { name: /^Saltmarsh/ })
  await saved(page, () => heading(page).click())
  const folded = async (where: Page) => {
    await expect(heading(where)).toHaveAttribute("aria-expanded", "false")
    await expect(threadNames(where)).toHaveText(["main"])
    await expect(title(where), "its open thread stays open").toHaveText("the road north")
  }
  await folded(page)
  await page.reload()
  await folded(page)
  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "" })
  const other = await elsewhere.newPage()
  await signIn(other, new URL(page.url()).pathname)
  await folded(other)
  await elsewhere.close()
  await heading(page).click()
  await expect(threadNames(page)).toHaveText(["the road north", "the tide is out", "main"])
  await check()
})

test("a reply being written shows in another browser, on its thread or its folded project, until it's stopped", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000)
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await createProject(page, "Saltmarsh")
  await startThreadIn(page, "Saltmarsh", "the road north")
  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 1280, height: 860 } })
  const other = await elsewhere.newPage()
  await signIn(other, "/v4/c/wren/t/main")
  await expect(threadNames(other)).toHaveText(["the road north", "main"])
  const spinners = (where: Page) => threads(where).getByRole("status", { name: "Working" })
  await expect(spinners(other)).toHaveCount(0)
  await box(page).fill("hold this request")
  await box(page).press("Enter")
  await expect(working(other, "the road north")).toBeVisible()
  await expect(spinners(other), "only its own row").toHaveCount(1)
  await expect(working(page, "the road north"), "here too").toBeVisible()
  await other.reload()
  await expect(working(other, "the road north"), "a page opened while it runs asks what is running").toBeVisible()
  await groupByProject(other)
  await threads(other)
    .getByRole("button", { name: /^Saltmarsh/ })
    .click()
  await expect(threadNames(other)).toHaveText(["main"])
  await expect(spinners(other), "its folded project says so for it").toHaveCount(1)
  await stopButton(page).click()
  await expect(spinners(other)).toHaveCount(0)
  await expect(spinners(page)).toHaveCount(0)
  await elsewhere.close()
  await check()
})

test("a thread being summed up says so in another browser, until the summary is written", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000)
  const check = await watchPage(page)
  await signIn(page)
  await createCharacter(page, "wren")
  await send(page, "light the lamp")
  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 1280, height: 860 } })
  const other = await elsewhere.newPage()
  await signIn(other, "/v4/c/wren/t/main")
  await page.getByRole("button", { name: "Thread options" }).click()
  await page.getByRole("menuitem", { name: "Sum up…" }).click()
  const asked = dialog(page, "Sum up this thread")
  await asked.getByLabel(/^What matters most/).fill("wait to be told")
  await asked.getByLabel(/^Turns to keep/).fill("0")
  await asked.getByRole("button", { name: "Sum it up", exact: true }).click()
  const told = other.getByRole("status").filter({ hasText: "wren is summing up the thread." })
  await expect(told).toBeVisible()
  await expect(working(other, "main")).toBeVisible()
  await other.reload()
  await expect(told, "a page opened meanwhile says so too").toBeVisible()

  await page.getByRole("link", { name: "New thread", exact: true }).click()
  await box(page).fill("finish the handover")
  await box(page).press("Enter")
  await expect(sendButton(page)).toBeVisible()
  await expect(told).toBeHidden()
  await expect(working(other, "main")).toHaveCount(0)
  await expect(other.getByRole("button", { name: "Carries on from a summary" })).toBeVisible()
  await expect(mine(other)).toHaveCount(0)
  await elsewhere.close()
  await check()
})
