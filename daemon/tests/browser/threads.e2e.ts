import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createProject, createThread, openProjects, send, signIn, threadIn, watchPage } from "./helpers.ts";

interface Spacing { lineHeight: string; paddingTop: string; paddingBottom: string; borderTopWidth: string; borderBottomWidth: string }
interface TextBox { rows: number; offsetHeight: number; ownerDocument: { defaultView: { getComputedStyle: (box: TextBox) => Spacing } | null } }

async function expectTextBoxesAsTallAsTheirRows(page: Page, where: string): Promise<void> {
  const boxes = await textBoxLines(page);
  expect(boxes.map((box) => box.rows), `${where} has an instructions and a files box`).toEqual([4, 3]);
  expect(boxes.map((box) => box.lines), where).toEqual([4, 3]);
}

async function textBoxLines(page: Page): Promise<{ rows: number; lines: number }[]> {
  return await page.locator("dialog[open] textarea").evaluateAll((boxes: TextBox[]) => boxes.map((box) => {
    const style = box.ownerDocument.defaultView?.getComputedStyle(box);
    if (style === undefined) throw new Error("the text box has no window");
    const chrome = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce((sum, part) => sum + Number.parseFloat(part), 0);
    return { rows: box.rows, lines: Math.round((box.offsetHeight - chrome) / Number.parseFloat(style.lineHeight) * 10) / 10 };
  }));
}

test("Back returns to the thread before and Forward comes back, and the tab names the thread and character", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await expect(page).toHaveTitle("main · wren");
  await createThread(page, "wren", "notes");
  await expect(page).toHaveTitle("notes · wren");
  await expect(page).toHaveURL(/\/workspace\/wren\/notes$/);
  await page.goBack();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(page).toHaveURL(/\/workspace\/wren\/main$/);
  await expect(page).toHaveTitle("main · wren");
  await page.goForward();
  await expect(page.locator(".topbar-thread")).toHaveText("notes");
  await expect(page).toHaveURL(/\/workspace\/wren\/notes$/);
  await page.goBack();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await page.goForward();
  await page.goBack();
  await expect(page.locator(".topbar-thread"), "Back pressed before the thread Forward asked for has come still ends on the thread before").toBeEnabled();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(page).toHaveURL(/\/workspace\/wren\/main$/);
  await page.goBack();
  await expect(page, "the address before the first thread was shown is not kept").not.toHaveURL(/\/workspace\/wren/);
  await finish();
});

interface Edges { left: number; right: number; top: number; bottom: number }

async function edgesOf(part: Locator): Promise<Edges> {
  const box = await part.boundingBox();
  if (box === null) throw new Error("a part of the row is not on the page");
  return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
}

interface Scrolled { scrollWidth: number; clientWidth: number }
const spill = (box: Scrolled) => box.scrollWidth - box.clientWidth;

async function expectRowLaidOut(row: Locator, where: string, selectors: readonly string[], end: string | undefined, button: string): Promise<void> {
  const item = row.locator(".sidebar-item");
  expect(await item.evaluate(spill), `${where}: nothing spills out of the row`).toBe(0);
  const [whole, around] = await Promise.all([edgesOf(row), edgesOf(item)]);
  const shown = [...selectors, ...(end === undefined ? [] : [end])];
  const parts = await Promise.all(shown.map((selector) => edgesOf(item.locator(selector))));
  for (const selector of shown.slice(1)) expect(await item.locator(selector).evaluate(spill), `${where}: ${selector} is not squeezed`).toBe(0);
  for (const [index, part] of parts.entries()) {
    expect(part.left, `${where}: ${String(shown[index])} starts inside the row`).toBeGreaterThanOrEqual(around.left);
    expect(part.right, `${where}: ${String(shown[index])} ends inside the row`).toBeLessThanOrEqual(around.right);
    expect(Math.abs((part.top + part.bottom) / 2 - (around.top + around.bottom) / 2), `${where}: ${String(shown[index])} sits on the row's midline`).toBeLessThanOrEqual(1.5);
    const next = parts[index + 1];
    if (next !== undefined) expect(part.right, `${where}: ${String(shown[index])} ends before the next starts`).toBeLessThanOrEqual(next.left);
  }
  await row.hover();
  await expect(row.locator(button), `${where}: the row's button shows under the pointer`).toHaveCSS("opacity", "1");
  if (end !== undefined) await expect(item.locator(end), `${where}: the button takes the place of ${end}`).toBeHidden();
  const [mark, pressed] = await Promise.all([edgesOf(item.locator(selectors.at(-1) ?? "")), edgesOf(row.locator(button))]);
  expect(mark.right, `${where}: the button leaves the row's marks showing`).toBeLessThanOrEqual(pressed.left);
  expect(pressed.right, `${where}: the button stays inside the row`).toBeLessThanOrEqual(whole.right);
}

async function rowAction(page: Page, label: string, item: string): Promise<void> {
  await page.getByRole("button", { name: `Options for ${label}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

test("a thread a reminder started waits for the user at the top of the sidebar, still does once opened, and is done with a click or an answer", async ({ page }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "sedge");
  await createProject(page, "Beans");
  const waiting = page.getByRole("group", { name: "Waiting for you" });
  const remind = async (note: string) => {
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await page.getByRole("button", { name: "New reminder", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New reminder" });
    await dialog.getByLabel("Note").fill(note);
    await dialog.getByLabel("Project").selectOption({ label: "Beans" });
    const soon = new Date(Date.now() + 3000);
    await dialog.getByLabel("When").fill(new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000).toISOString().slice(0, 19));
    await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(waiting.locator(".thread-row")).toHaveCount(1, { timeout: 25_000 });
    await expect(waiting.locator(".row-detail")).toHaveText("In Beans");
    await expect(waiting.locator(".row-time")).toHaveText(/^(now|1m)$/);
    await expect(waiting.locator(".unread-dot")).toBeVisible();
  };
  await remind("water the beans");
  await waiting.locator(".sidebar-item").click();
  await expect(page.locator("article.message.assistant").last()).toContainText("water the beans");
  await expect(waiting.locator(".unread-dot"), "it has been read").toHaveCount(0);
  await expect(waiting.locator(".sidebar-item"), "and still waits").toHaveAttribute("aria-current", "page");
  const laidOut = async (where: string) => {
    const row = waiting.locator(".thread-row");
    await expect(row, `${where}: the list has loaded`).toBeVisible();
    const [around, item, done, list] = await Promise.all([edgesOf(row), edgesOf(row.locator(".sidebar-item")), edgesOf(row.locator(".waiting-done")), edgesOf(page.locator(".sidebar-list"))]);
    expect(item.right, `${where}: Done sits beside the thread`).toBeLessThanOrEqual(done.left);
    expect(done.right, `${where}: Done stays inside its row`).toBeLessThanOrEqual(around.right);
    expect(around.right, `${where}: the row stays inside the list`).toBeLessThanOrEqual(list.right);
    const [name, detail] = await Promise.all([edgesOf(row.locator(".sidebar-name")), edgesOf(row.locator(".row-detail"))]);
    expect(name.bottom, `${where}: the project sits under the name`).toBeLessThanOrEqual(detail.top + 1);
  };
  await laidOut("default text");
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await laidOut("largest text");
  await waiting.getByRole("button", { name: /^Done with / }).click();
  await expect(waiting).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(waiting, "done is kept by the daemon").toHaveCount(0);

  await remind("pick the beans");
  await waiting.locator(".sidebar-item").click();
  await send(page, "already picked");
  await expect(waiting, "an answer ends the wait").toHaveCount(0);
  await finish();
});

test("a thread marked as waiting from its own menu or the sidebar's waits at the top of the sidebar, read and left or not, until the user answers in it or is done with it", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "teal");
  await createThread(page, "teal", "later");
  const waiting = page.getByRole("group", { name: "Waiting for you" });
  await expect(waiting).toHaveCount(0);
  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Mark as waiting", exact: true }).click();
  await expect(page.getByText("Marked as waiting for you")).toBeVisible();
  await expect(waiting.locator(".sidebar-name")).toHaveText("later");
  await expect(waiting.locator(".unread-dot"), "it stays read").toHaveCount(0);
  await createThread(page, "teal", "elsewhere");
  await page.reload();
  await expect(waiting.locator(".sidebar-name"), "the daemon keeps it").toHaveText("later");
  await waiting.locator(".sidebar-item").click();
  await expect(page.locator(".topbar-thread")).toHaveText("later");
  await expect(waiting.locator(".sidebar-item"), "opening it isn't answering it").toHaveAttribute("aria-current", "page");
  await send(page, "here is my answer");
  await expect(waiting, "an answer ends the wait").toHaveCount(0);
  await rowAction(page, "later", "Mark as waiting");
  await expect(waiting.locator(".sidebar-name")).toHaveText("later");
  await waiting.getByRole("button", { name: "Done with later", exact: true }).click();
  await expect(waiting, "and so does Done").toHaveCount(0);
  await finish();
});

test("the sidebar's sections fold away and stay folded, a thread in a project says which project and folder, and a hidden thread leaves both layouts, is found under Hidden and comes back from there", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "dunlin");
  await createProject(page, "Saltmarsh");
  await openProjects(page);
  await page.getByRole("button", { name: "Options for Saltmarsh", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit project…", exact: true }).click();
  const project = page.getByRole("dialog", { name: "Edit Saltmarsh" });
  await project.getByLabel("Folder").fill("stories");
  await project.getByRole("button", { name: "Save", exact: true }).click();
  await expect(project).toBeHidden();
  for (const name of ["tide", "road", "tap"]) await createThread(page, "dunlin", name);
  await rowAction(page, "tide", "Move to project…");
  const move = page.getByRole("dialog", { name: "Move “tide”" });
  await move.getByLabel("Project").selectOption({ label: "Saltmarsh" });
  await move.getByRole("button", { name: "Move", exact: true }).click();
  await expect(move).toBeHidden();
  await rowAction(page, "road", "Mark as waiting");
  const list = page.getByRole("navigation", { name: "dunlin threads" });
  const headings = list.locator(".thread-group-name");
  const rows = list.locator(".thread-row .sidebar-name");
  await expect(headings).toHaveText(["Waiting for you", "Recent"]);
  await expect(rows).toHaveText(["road", "tap", "tide", "main"]);
  await expect(list.locator(".row-detail"), "only the one in a project has a second line").toHaveText(["In stories / Saltmarsh"]);

  const fold = (name: string) => list.getByRole("button", { name, exact: true });
  await fold("Recent").click();
  await expect(rows).toHaveText(["road"]);
  await fold("Waiting for you").click();
  await expect(rows).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(fold("Recent"), "they stay folded").toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(0);
  await fold("Waiting for you").click();
  await fold("Recent").click();
  await expect(rows).toHaveText(["road", "tap", "tide", "main"]);

  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Hide from sidebar", exact: true }).click();
  await expect(rows, "the open thread can be hidden too").toHaveText(["road", "tide", "main"]);
  await expect(page.locator(".topbar-thread"), "and stays open").toHaveText("tap");
  await send(page, "still dripping");
  const hidden = list.locator("button.system", { hasText: "Hidden" });
  await expect(hidden).toHaveAttribute("aria-current", "true");
  await expect(rows, "a new message doesn't bring it back").toHaveText(["road", "tide", "main"]);
  await groupByProject(page);
  await expect(list.locator(".project-path").filter({ hasText: "Saltmarsh" })).toHaveText("stories / Saltmarsh");
  await expect(rows.filter({ hasText: "tap" })).toHaveCount(0);
  await hidden.click();
  await expect(page.getByRole("heading", { name: "Hidden", level: 1 })).toBeVisible();
  await expect(page.getByRole("list", { name: "Hidden threads" }).locator(".pg-row-name")).toHaveText(["tap"]);
  await page.getByRole("button", { name: "Show tap in the sidebar", exact: true }).click();
  await expect(page.getByText("No hidden threads.")).toBeVisible();
  await expect(hidden).toHaveCount(0);
  await expect(rows.filter({ hasText: "tap" })).toHaveCount(1);
  await finish();
});

async function groupByProject(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sidebar view", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Group by project", exact: true }).click();
  await expect(page.locator(".sidebar-list .thread-group-name")).toHaveText(["Projects"]);
}

test("a row's name, unsent mark, unread dot and pin sit on one line inside it in either order, the dot only while there are unread messages, and under the pointer its button leaves the marks showing, at the largest text and on the narrowest phone", async ({ page }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  const long = "a-thread-whose-name-runs-on-well-past-the-sidebar";
  await signIn(page);
  await createCharacter(page, "kestrel");
  await createThread(page, "kestrel", long);
  await rowAction(page, long, "Pin");
  const row = page.locator(".sidebar-list .thread-row", { has: page.getByText(long, { exact: true }) });
  await expect(row.locator(".sidebar-icon")).toBeVisible();
  await page.getByLabel("Message", { exact: true }).fill("words not sent yet");
  await createThread(page, "kestrel", "quiet");
  await expect(row.locator(".sidebar-draft")).toBeVisible();
  const pinned = async (where: string) => { await expectRowLaidOut(row, `pinned, ${where}`, [".sidebar-name", ".sidebar-draft", ".sidebar-icon"], ".row-time", ".thread-more"); };
  const pinnedUnread = async (where: string) => { await expectRowLaidOut(row, `pinned and unread, ${where}`, [".sidebar-name", ".sidebar-draft", ".unread-dot", ".sidebar-icon"], ".row-time", ".thread-more"); };
  const waiting = async (where: string) => { await expectRowLaidOut(row, `waiting, ${where}`, [".sidebar-name", ".sidebar-draft", ".unread-dot", ".row-time"], undefined, ".waiting-done"); };
  const grouped = async (where: string) => { await expectRowLaidOut(row, `by project, ${where}`, [".sidebar-name", ".sidebar-draft", ".unread-dot", ".sidebar-icon"], ".row-time", ".thread-more"); };
  const unread = async () => { await expect(row.locator(".sidebar-item > .sr-only")).toHaveText("(1 unread message)"); };
  const narrowest = async () => {
    await page.setViewportSize({ width: 280, height: 653 });
    await page.getByRole("button", { name: /^Open sidebar/ }).click();
    await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  };
  await pinned("default text");

  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto(`/workspace/kestrel/${long}`);
  await send(other, "written from another tab");
  await other.close();
  await unread();
  const quietRow = page.locator(".sidebar-list .thread-row", { has: page.getByText("quiet", { exact: true }) });
  await expect(row.locator(".unread-dot"), "an unread thread has its dot").toBeVisible();
  await expect(quietRow.locator(".unread-dot"), "a read thread has none").toHaveCount(0);
  await pinnedUnread("default text");
  await rowAction(page, long, "Unpin");
  await expect(row.locator(".waiting-done")).toBeVisible();
  await waiting("default text");
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await unread();
  await waiting("largest text");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expect(row.locator(".sidebar-icon")).toBeVisible();
  await pinnedUnread("largest text");
  await narrowest();
  await pinnedUnread("narrowest phone");
  await groupByProject(page);
  await unread();
  await grouped("narrowest phone");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "desktop");
  await grouped("largest text");
  await finish();
});

async function expectHeaderLaidOut(page: Page, where: string): Promise<void> {
  const header = page.locator(".sidebar-header");
  expect(await header.evaluate(spill), `${where}: nothing spills out of the header`).toBe(0);
  const around = await edgesOf(header);
  const named = ["avatar", "name", "chevron", "+", "collapse"];
  const parts = await Promise.all([
    edgesOf(header.locator(".sidebar-character .avatar")), edgesOf(header.locator(".sidebar-character-name")), edgesOf(header.locator(".sidebar-character-chevron")),
    edgesOf(header.getByRole("button", { name: "New thread", exact: true })), edgesOf(header.getByRole("button", { name: /^(Collapse|Close) sidebar$/ })),
  ]);
  for (const [index, part] of parts.entries()) {
    expect(part.left, `${where}: the ${String(named[index])} starts inside the header`).toBeGreaterThanOrEqual(around.left);
    expect(part.right, `${where}: the ${String(named[index])} ends inside the header`).toBeLessThanOrEqual(around.right);
    expect(Math.abs((part.top + part.bottom) / 2 - (around.top + around.bottom) / 2), `${where}: the ${String(named[index])} sits on the header's midline`).toBeLessThanOrEqual(1.5);
    const next = parts[index + 1];
    if (next !== undefined) expect(part.right, `${where}: the ${String(named[index])} ends before the ${String(named[index + 1])} starts`).toBeLessThanOrEqual(next.left);
  }
}

test("another character's unread replies light the header's chevron, count beside it in the character menu and in the tab's title, and the switcher goes back to its thread", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "kestrel");
  await createThread(page, "kestrel", "quiet");
  await createCharacter(page, "wren");
  await expect(page).toHaveTitle("main · wren");
  const header = page.locator(".sidebar-character");
  const lit = header.locator(".sidebar-character-chevron .sr-only");
  await expect(lit).toHaveCount(0);
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto("/workspace/kestrel/main");
  await send(other, "written from another tab");
  await other.close();
  await expect(lit).toHaveText("(unread messages from other characters)");
  await expect(page).toHaveTitle("(1) main · wren");
  await header.click();
  const characters = page.getByRole("menu", { name: "Characters" });
  await expect(characters.getByRole("menuitem").filter({ hasText: "kestrel" }).locator(".menu-detail")).toHaveText("1 unread");
  await expect(characters.getByRole("menuitem").filter({ hasText: "wren" })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(characters).toBeHidden();
  await expectHeaderLaidOut(page, "default text");

  const switcher = page.getByRole("dialog", { name: "Command palette" });
  await page.getByRole("button", { name: /^Search threads or commands/ }).click();
  await expect(switcher.getByRole("option").first()).toHaveText(/^quiet.*kestrel$/);
  await page.keyboard.press("Enter");
  await expect(page.locator(".topbar-thread")).toHaveText("quiet");
  await expect(page).toHaveURL(/\/workspace\/kestrel\/quiet$/);
  await expect(page).toHaveTitle("(1) quiet · kestrel");
  await expect(lit, "the unread are the open character's own now").toHaveCount(0);
  await page.getByRole("button", { name: /^Search threads or commands/ }).click();
  await expect(switcher.getByRole("option").first()).toHaveText(/^main.*wren$/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/workspace\/wren\/main$/);
  await expect(lit).toHaveText("(unread messages from other characters)");

  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(lit).toHaveText("(unread messages from other characters)");
  await expectHeaderLaidOut(page, "largest text");
  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  await expectHeaderLaidOut(page, "narrowest phone");
  await finish();
});

test("pinned threads lead and the rest follow by last message, or each sits under its project; the Archived entry counts archived threads and opens their page; and a long character name gives way to the header's buttons, at the largest text and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  const long = "a-character-whose-name-runs-on-past-the-sidebar";
  await signIn(page);
  await createCharacter(page, long);
  for (const name of ["kept", "shelved", "stacked", "loose", "gone"]) await createThread(page, long, name);
  await rowAction(page, "kept", "Pin");
  await createProject(page, "Shelf");
  for (const name of ["shelved", "stacked"]) {
    await rowAction(page, name, "Move to project…");
    const move = page.getByRole("dialog", { name: `Move “${name}”` });
    await move.getByLabel("Project").selectOption({ label: "Shelf" });
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await expect(move).toBeHidden();
  }
  await rowAction(page, "gone", "Archive…");
  const archive = page.getByRole("dialog", { name: "Archive “gone”?" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(archive).toBeHidden();
  const list = page.getByRole("navigation", { name: `${long} threads` });
  const archived = list.locator("button.system", { hasText: "Archived" });
  const headings = list.locator(".thread-group-name");
  const rows = list.locator(".thread-row .sidebar-name");
  await expect(headings).toHaveText(["Pinned", "Recent"]);
  await expect(rows).toHaveText(["kept", "loose", "stacked", "shelved", "main"]);
  await expect(threadIn(list, "shelved").locator(".row-detail"), "a thread says its project").toHaveText("In Shelf");
  await expect(archived.locator(".sidebar-count")).toHaveText("1");

  await openProjects(page);
  await page.locator(".pj-open", { hasText: "Shelf" }).click();
  await expect(page.getByRole("heading", { name: "Shelf", level: 1 })).toBeVisible();
  await expect(page.getByRole("list", { name: "Threads" }).locator(".pg-name")).toHaveText(["stacked", "shelved"]);
  await archived.click();
  await expect(page.getByRole("heading", { name: "Archived", level: 1 })).toBeVisible();
  await expect(page.getByRole("list", { name: "Archived threads" }).locator(".pg-row-name")).toHaveText(["gone"]);

  const inside = async (where: string, part: Locator) => {
    await page.mouse.move(0, 0);
    const [side, box] = await Promise.all([edgesOf(list), edgesOf(part)]);
    expect(box.left, `${where} starts inside the list`).toBeGreaterThanOrEqual(side.left);
    expect(box.right, `${where} ends inside the list`).toBeLessThanOrEqual(side.right + 1);
  };
  const measure = async (where: string) => {
    await inside(`${where}: the Archived entry`, archived);
    const [entry, count] = await Promise.all([edgesOf(archived), edgesOf(archived.locator(".sidebar-count"))]);
    expect(count.right, `${where}: the archived count stays inside its row`).toBeLessThanOrEqual(entry.right);
    await expectHeaderLaidOut(page, where);
  };
  await measure("default text");
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(archived.locator(".sidebar-count")).toHaveText("1");
  await inside("largest text: a thread's row", threadIn(list, "shelved"));
  await measure("largest text");
  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  await inside("narrowest phone: a thread's row", threadIn(list, "shelved"));
  await measure("narrowest phone");

  await groupByProject(page);
  await expect(list.locator(".project-item .sidebar-name"), "a project without one of the latest threads comes after").toHaveText(["No project", "Shelf"]);
  await expect(rows, "each thread is under its project").toHaveText(["loose", "kept", "main", "stacked", "shelved"]);
  await inside("narrowest phone: a project's row", list.locator(".project-item", { hasText: "Shelf" }));
  await inside("narrowest phone: a project's thread", threadIn(list, "shelved"));
  await measure("narrowest phone by project");

  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page.locator(".empty-title")).toHaveText(`New thread with ${long}`);
  await finish();
});

test("with more threads than the sidebar holds and archived ones below them, wheeling over the list or the chat scrolls only what is under the pointer, and the window itself never moves", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  for (const name of ["one", "two", "three", "four", "five", "six", "gone"]) await createThread(page, "ada", name);
  await rowAction(page, "gone", "Archive…");
  const archive = page.getByRole("dialog", { name: "Archive “gone”?" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(archive).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 420 });
  const list = page.getByRole("navigation", { name: "ada threads" });
  await expect(list.locator("button.system .sidebar-count")).toHaveText("1");
  expect(await list.evaluate((nav: { scrollHeight: number; clientHeight: number }) => nav.scrollHeight > nav.clientHeight), "the list is longer than the room it has").toBe(true);
  const window = async () => await page.evaluate("[document.scrollingElement.scrollHeight, innerHeight, scrollX, scrollY]");
  expect(await window(), "nothing in the page reaches past the window").toEqual([420, 420, 0, 0]);
  for (const over of [list, page.getByRole("log")]) {
    const box = await edgesOf(over);
    await page.mouse.move((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    for (let turn = 0; turn < 12; turn += 1) await page.mouse.wheel(0, 400);
    await expect.poll(async () => await window()).toEqual([420, 420, 0, 0]);
  }
  expect(await list.evaluate((nav: { scrollTop: number }) => nav.scrollTop), "the list scrolled itself").toBeGreaterThan(0);
  await page.evaluate("document.scrollingElement.scrollTo(0, 500); document.querySelector('.sidebar-list .sr-only')?.scrollIntoView()");
  expect(await window(), "nor does anything scroll it on purpose").toEqual([420, 420, 0, 0]);
  await finish();
});

test.describe("on a touch screen", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 1000, height: 700 } });

  test("each row shows its options button after its name without a hover, and the header's buttons sit after the character's name", async ({ page }) => {
    const finish = await watchPage(page);
    await signIn(page);
    await createCharacter(page, "plover");
    const row = page.locator(".sidebar-list .thread-row", { has: page.getByText("main", { exact: true }) });
    const more = row.locator(".thread-more");
    await expect(more).toBeVisible();
    const [name, options, around] = await Promise.all([edgesOf(row.locator(".sidebar-name")), edgesOf(more), edgesOf(row)]);
    expect(name.right).toBeLessThanOrEqual(options.left);
    expect(options.right).toBeLessThanOrEqual(around.right);
    expect(await more.evaluate((button: { ownerDocument: { defaultView: { getComputedStyle: (part: unknown) => { opacity: string } } | null } }) => button.ownerDocument.defaultView?.getComputedStyle(button).opacity)).toBe("1");
    await expectHeaderLaidOut(page, "touch screen");
    await finish();
  });
});

interface Styled { ownerDocument: { defaultView: { getComputedStyle: (part: Styled) => { color: string; fontSize: string } } | null } }
const looks = (part: Styled) => { const style = part.ownerDocument.defaultView?.getComputedStyle(part); return [style?.color, Number.parseFloat(style?.fontSize ?? "0")] as const; };
const midline = (edges: Edges) => (edges.top + edges.bottom) / 2;

test("the context chip sits in the top bar without widening it, at the largest text and the narrowest desktop, and its dialog lines each count up at the right, on the narrowest phone too", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "petrel");
  await send(page, "hello there");
  const chip = page.getByRole("button", { name: /^Context \d+%$/ });
  const dialog = page.getByRole("dialog", { name: "Compact thread" });
  const measureDialog = async (where: string, oneLine: boolean) => {
    const rows = dialog.locator(".context-limit");
    await expect(rows).toHaveCount(3);
    expect(await dialog.locator("form").evaluate(spill), `${where}: nothing spills out of the dialog`).toBe(0);
    const list = await edgesOf(dialog.locator(".context-limit-list"));
    const [nameLooks, valueLooks] = await Promise.all([rows.first().locator("dt").evaluate(looks), rows.first().locator("dd").evaluate(looks)]);
    expect(nameLooks[0], `${where}: a count's name is quieter than its value`).not.toBe(valueLooks[0]);
    const [words, bar] = await Promise.all([edgesOf(rows.first().locator("dd > span").first()), edgesOf(rows.locator(".budget-chip-bar"))]);
    expect([bar.right, bar.right - bar.left], `${where}: the bar is last and full width`).toEqual([list.right, 56]);
    expect(Math.abs(midline(bar) - midline(words)), `${where}: the bar sits on its number's midline`).toBeLessThanOrEqual(1);
    expect(bar.left - words.right, `${where}: the bar keeps a little way from its number`).toBeCloseTo(10, 0);
    let above: Edges | undefined;
    for (const index of [0, 1, 2]) {
      const row = rows.nth(index);
      const [name, value] = await Promise.all([edgesOf(row.locator("dt")), edgesOf(row.locator("dd"))]);
      expect(value.right, `${where}: row ${String(index)}'s value ends at the list's right edge`).toBeCloseTo(list.right, 0);
      if (oneLine) expect(Math.abs(midline(name) - midline(value)), `${where}: row ${String(index)} is one line`).toBeLessThanOrEqual(1);
      expect(name.right <= value.left || name.bottom <= value.top, `${where}: row ${String(index)}'s name ends before its value or above it`).toBe(true);
      if (name.bottom <= value.top) expect(value.top - name.bottom, `${where}: row ${String(index)}'s value sits a little under its name`).toBeCloseTo(2, 0);
      expect(name.right, `${where}: row ${String(index)}'s name stays inside the list`).toBeLessThanOrEqual(list.right);
      const top = Math.min(name.top, value.top);
      if (above !== undefined) expect(top - above.bottom, `${where}: row ${String(index)} sits just under the one before`).toBeGreaterThanOrEqual(4);
      if (above !== undefined) expect(top - above.bottom, `${where}: row ${String(index)} sits just under the one before`).toBeLessThanOrEqual(8);
      above = { ...value, top, bottom: Math.max(name.bottom, value.bottom) };
    }
  };
  await chip.click();
  await measureDialog("desktop", true);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await createThread(page, "petrel", "a-very-long-thread-name-that-goes-on-and-on-and-on");
  const measureBar = async (where: string) => {
    const bar = page.locator(".topbar");
    expect(await bar.evaluate(spill), `${where}: nothing spills out of the top bar`).toBe(0);
    expect(await chip.evaluate(spill), `${where}: the chip is not squeezed`).toBe(0);
    const [title, shown, options] = await Promise.all([edgesOf(page.locator(".topbar-title")), edgesOf(chip), edgesOf(page.getByRole("button", { name: "Thread options" }))]);
    expect(title.right, `${where}: the thread's name stops before the chip`).toBeLessThanOrEqual(shown.left);
    expect(shown.right, `${where}: the chip ends before the options button`).toBeLessThanOrEqual(options.left);
    expect(Math.abs(midline(shown) - midline(options)), `${where}: the chip sits on the options button's midline`).toBeLessThanOrEqual(1);
  };
  await measureBar("default text");
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(chip).toBeVisible();
  await measureBar("largest text");
  await page.setViewportSize({ width: 870, height: 700 });
  await expect(page.getByRole("complementary", { name: "Characters and threads" })).toBeVisible();
  await measureBar("narrowest desktop");

  await threadIn(page.locator(".sidebar-list"), "main").click();
  const open = page.locator(".topbar-thread");
  await expect(open).toHaveText("main");
  await expect(open, "the thread has opened, which closes any dialog of the one before").toBeEnabled();
  await page.setViewportSize({ width: 280, height: 653 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "mobile");
  await expect(chip).toBeHidden();
  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Compact…" }).click();
  await measureDialog("narrowest phone", false);
  await finish();
});

test("the longest project name leaves the project page's top bar in order: its button keeps inside the bar and clear of the names, which end in an ellipsis, and on a phone it says only New thread", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  const name = "An extraordinarily long project name for the garden, its beds and all its paths!";
  await createProject(page, name);
  const button = page.getByRole("button", { name: `New thread in ${name}`, exact: true });
  for (const [width, words] of [[1440, `New thread in ${name}`], [880, `New thread in ${name}`], [390, "New thread"], [320, "New thread"]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".shell")).toHaveAttribute("data-layout", width > 860 ? "desktop" : "mobile");
    await expect(button).toHaveText(words);
    const bar = await edgesOf(page.locator(".pg .topbar"));
    const action = await edgesOf(button);
    expect(action.right, `the button ends inside the bar at ${String(width)}`).toBeLessThanOrEqual(bar.right);
    for (const shown of [".topbar-name", ".topbar-thread"]) {
      const text = await edgesOf(page.locator(`.pg ${shown}`));
      expect(text.right - text.left, `${shown} shows at ${String(width)}`).toBeGreaterThan(20);
      expect(text.right, `${shown} ends before the button at ${String(width)}`).toBeLessThanOrEqual(action.left);
    }
  }
  await check();
});

test("New thread opens an empty page where its model can be chosen, and the first message there makes the thread on that model, opens it with the reply, and the thread is named from that message", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page).toHaveURL(/#new$/);
  await expect(page.locator(".empty-title")).toHaveText("New thread with wren");
  await expect(page.locator(".topbar-thread")).toHaveText("New thread");
  const box = page.getByLabel("Message", { exact: true });
  await expect(box).toBeFocused();
  await expect(page.locator(".model-chip")).toHaveText("claude-opus-4-8");
  await page.locator(".model-chip").click();
  const picker = page.getByRole("dialog", { name: "Model for new thread" });
  await picker.getByRole("option", { name: /^anthropic:fast-fixture/ }).click();
  await picker.getByRole("button", { name: "Choose", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(page.locator(".model-chip")).toHaveText("fast-fixture");
  await box.fill("Could you sort the lighthouse photos?");
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText("Could you sort the lighthouse photos?");
  await expect(page).toHaveURL(/\/workspace\/wren\/could-you-sort-the-lighthouse$/);
  await expect(page.locator(".topbar-thread")).toHaveText("Sorting the lighthouse photos");
  await expect(page.locator(".model-chip")).toHaveText("fast-fixture");
  await expect(page.getByRole("navigation", { name: "wren threads" }).getByText("Sorting the lighthouse photos")).toBeVisible();
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
  await expect(page.locator(".model-chip"), "the next new thread starts from the character's default again").toHaveText("claude-opus-4-8");
  await finish();
});

test("a dialog's text boxes are as many lines tall as their rows, at the default and the largest text size", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "tern");
  await createProject(page, "Notes");
  for (const size of ["default", "larger"]) {
    if (size === "larger") {
      await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
      await page.reload();
      await expect(page.getByRole("heading", { name: "Notes", level: 1 })).toBeVisible();
    }
    await openProjects(page);
    await page.getByRole("button", { name: "New project", exact: true }).click();
    const fresh = page.getByRole("dialog", { name: "New project" });
    await expect(fresh).toBeVisible();
    await expectTextBoxesAsTallAsTheirRows(page, `New project at the ${size} size`);
    await page.keyboard.press("Escape");
    await expect(fresh).toBeHidden();
    await page.locator(".pj-open", { hasText: "Notes" }).click();
    await page.getByRole("button", { name: "Edit project", exact: true }).click();
    const editing = page.getByRole("dialog", { name: "Edit Notes" });
    await expect(editing).toBeVisible();
    await expectTextBoxesAsTallAsTheirRows(page, `Edit Notes at the ${size} size`);
    await page.keyboard.press("Escape");
    await expect(editing).toBeHidden();
  }
  await finish();
});
