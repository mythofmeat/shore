import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { PASSWORD, connected, createCharacter, createProject, openProjects, send, signIn, threadIn, watchPage } from "./helpers.ts";

const rowOf = (page: Page, project: string) => page.getByRole("table", { name: "Projects" }).getByRole("row").filter({ has: page.getByText(project, { exact: true }) });

async function openProject(page: Page, project: string): Promise<void> {
  await openProjects(page);
  await rowOf(page, project).locator(".pj-open").click();
  await expect(page.getByRole("heading", { name: project, level: 1 })).toBeVisible();
}

async function moveToFolder(page: Page, project: string, folder: string): Promise<void> {
  await page.getByRole("button", { name: `Options for ${project}`, exact: true }).click();
  await page.getByRole("menuitem", { name: /^Move to (another )?folder…$/ }).click();
  const dialog = page.getByRole("dialog", { name: `Move ${project}` });
  await dialog.getByLabel("Folder").fill(folder);
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function startThreadIn(page: Page, project: string, message: string): Promise<void> {
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(message);
  await page.locator(".project-choice").click();
  await page.getByRole("menuitem", { name: project, exact: true }).click();
  await expect(page.locator(".project-choice")).toHaveText(project);
  await expect(box, "what was typed comes along").toHaveValue(message);
  await send(page, message);
}

async function groupByProject(page: Page, on: boolean): Promise<void> {
  await page.getByRole("button", { name: "Sidebar view", exact: true }).click();
  const group = page.getByRole("menuitemcheckbox", { name: "Group by project", exact: true });
  await expect(group).toHaveAttribute("aria-checked", String(!on));
  await saved(page, async () => { await group.click(); });
}

test("projects are filed into folders on their page, whose chips show one folder's at a time, kept through a reload, and a folder is renamed or removed there", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  for (const name of ["Saltmarsh", "Cyrodiil", "Homepage"]) await createProject(page, name);
  await openProjects(page);
  const names = page.locator(".pj-name");
  await expect(names).toHaveText(["Cyrodiil", "Homepage", "Saltmarsh"]);
  await moveToFolder(page, "Saltmarsh", "rp");
  await moveToFolder(page, "Cyrodiil", "RP");
  const chips = page.getByRole("group", { name: "Folders" }).locator(".pj-chip");
  await expect(chips).toHaveText(["All 3", "rp 2"]);
  await chips.nth(1).click();
  await expect(names).toHaveText(["Cyrodiil", "Saltmarsh"]);
  await page.reload();
  await expect(names, "the address keeps the folder").toHaveText(["Cyrodiil", "Saltmarsh"]);
  await rowOf(page, "Saltmarsh").locator(".pj-open").click();
  await expect(page.locator(".pg-sub")).toContainText("In rp.");
  await page.getByRole("button", { name: "rp", exact: true }).click();
  await expect(names).toHaveText(["Cyrodiil", "Saltmarsh"]);
  await page.getByRole("button", { name: "Options for folder rp", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename folder…" }).click();
  const rename = page.getByRole("dialog", { name: "Rename rp" });
  await rename.getByLabel("Name", { exact: true }).fill("Roleplay");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(rename).toBeHidden();
  await expect(chips).toHaveText(["All 3", "Roleplay 2"]);
  await expect(chips.nth(1), "the page follows the folder to its new name").toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Options for folder Roleplay", exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove folder" }).click();
  await expect(page.getByText("Removed folder Roleplay and kept its 2 projects")).toBeVisible();
  await expect(chips).toHaveCount(0);
  await expect(names).toHaveText(["Cyrodiil", "Homepage", "Saltmarsh"]);
  await finish();
});

test("archiving a project archives its threads with it and leaves the open one for another, and unarchiving it brings them back with all they said", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await send(page, "good morning");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  await startThreadIn(page, "Saltmarsh", "the road north");
  const list = page.getByRole("navigation", { name: "wren threads" });
  const threads = list.locator(".thread-row .sidebar-name");
  await expect(threads).toHaveText(["the road north", "the tide is out", "main"]);
  await page.getByRole("button", { name: "Saltmarsh", exact: true }).click();
  await page.getByRole("button", { name: "Archive project…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Archive Saltmarsh?" });
  await expect(dialog).toContainText("This project and its 2 threads will move to Archived. Unarchiving the project brings them back. Shore will switch to your most recently active thread.");
  await dialog.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("Archived Saltmarsh and its 2 threads")).toBeVisible();
  await expect(threads, "none of its threads is left in the sidebar").toHaveText(["main"]);
  await threads.click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(page.locator("article.message.user")).toContainText("good morning");

  await list.locator("button.system").click();
  const gone = page.getByRole("list", { name: "Archived projects" }).getByRole("listitem");
  await expect(gone.locator(".pg-row-meta")).toContainText("2 threads");
  await expect(page.getByText("No archived threads outside archived projects.")).toBeVisible();
  await gone.getByRole("button", { name: "Saltmarsh", exact: true }).click();
  await expect(page.getByRole("list", { name: "Threads" }).locator(".pg-name")).toHaveText(["the road north", "the tide is out"]);
  await page.getByRole("button", { name: "Unarchive project", exact: true }).click();
  await expect(page.getByText("Unarchived Saltmarsh with 2 threads")).toBeVisible();
  await expect(threads, "where they were").toHaveText(["the road north", "the tide is out", "main"]);
  await threadIn(list, "the road north").click();
  await expect(page.locator(".topbar-thread")).toHaveText("the road north");
  await expect(page.locator("article.message.user")).toContainText("the road north");
  await send(page, "and so it goes on");
  await finish();
});

test.describe("a project with many wakes", () => {
  test.use({ wakeSeed: true });

  test("has its threads ticked and archived together, and leads to its quiet wakes on Activity, the older ones once asked for", async ({ page }) => {
    const finish = await watchPage(page);
    await signIn(page);
    await createCharacter(page, "willow");
    await openProject(page, "Garden");
    const threads = page.getByRole("list", { name: "Threads" });
    await expect(threads.locator(".pg-name")).toHaveText(["Broad beans", "Bed three is dry", "The compost heap", "Slugs", "Seed order"]);
    await page.getByRole("button", { name: "Select threads", exact: true }).click();
    await threads.getByRole("checkbox", { name: /^Slugs/ }).click();
    await threads.getByRole("listitem").filter({ hasText: "The compost heap" }).click({ position: { x: 4, y: 4 } });
    await expect(threads.getByRole("checkbox", { checked: true }), "anywhere on a row ticks it").toHaveCount(2);

    await page.setViewportSize({ width: 1440, height: 420 });
    await page.evaluate("document.querySelector('.pg-thread:nth-child(3)').scrollIntoView({ block: 'start' })");
    const bar = page.locator(".pg-selection");
    const top = async (of: Locator) => { const box = await of.boundingBox(); return box === null ? undefined : Math.round(box.y); };
    await expect.poll(async () => await top(bar), "what archives them stays in sight as the list goes by").toBe(await top(page.locator(".pg-scroll")));
    await page.getByRole("button", { name: "Archive 2 threads", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Archive 2 threads?" });
    await expect(dialog).toContainText("“The compost heap” and “Slugs” will move to Archived. willow will no longer see them in its overview, though their messages remain searchable.");
    await dialog.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByText("Archived 2 threads", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(threads.locator(".pg-name")).toHaveText(["Broad beans", "Bed three is dry", "Seed order"]);
    await expect(page.getByRole("checkbox"), "with those gone there is nothing left to choose").toHaveCount(0);
    await expect(threads.getByRole("button", { name: /^Broad beans/ }), "the focus goes to the first thread left").toBeFocused();
    await expect(page.locator(".sidebar button.system", { hasText: "Archived" }).locator(".sidebar-count")).toHaveText("3");

    await page.getByRole("button", { name: "33 quiet wakes", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Activity", level: 1 })).toBeVisible();
    const lists = page.getByRole("group", { name: "Show" }).getByRole("button");
    const wakes = page.getByRole("list", { name: "Wakes" }).locator("[data-thread]");
    await expect(lists).toHaveText(["Scheduled 1", "On trigger 0", "All wakes 35", "Quiet wakes 33", "Wrote to you 2"]);
    await expect(lists.nth(3)).toHaveAttribute("aria-pressed", "true");
    await expect(wakes).toHaveCount(30);
    await page.getByRole("button", { name: "Show older", exact: true }).click();
    await expect(wakes).toHaveCount(33);
    await expect(wakes.nth(30).getByRole("button"), "the focus goes on from where it was").toBeFocused();
    await page.getByRole("combobox", { name: "Project" }).selectOption("All projects");
    await lists.nth(4).click();
    await expect(wakes.locator(".act-thread")).toHaveText(["Bed three is dry", "Frost tonight"]);
    await page.reload();
    await expect(lists.nth(4), "the address keeps the list").toHaveAttribute("aria-pressed", "true");
    await wakes.first().getByRole("button", { name: "Open Bed three is dry", exact: true }).click();
    await expect(page.locator(".topbar-thread")).toHaveText("Bed three is dry");
    await finish();
  });

  test("keeps its threads, what archives them and its wakes inside the narrowest phone, at the largest text too", async ({ page }) => {
    const finish = await watchPage(page);
    await signIn(page);
    await createCharacter(page, "willow");
    await page.setViewportSize({ width: 280, height: 653 });
    await expect(page.locator(".shell")).toHaveAttribute("data-layout", "mobile");
    const fits = async (where: string, ...parts: Locator[]) => {
      expect(await page.locator(".pg-scroll").evaluate((box: Measured) => box.scrollWidth - box.clientWidth), `${where}: nothing reaches past the page`).toBe(0);
      for (const [at, part] of parts.entries()) {
        const box = await part.boundingBox();
        if (box === null) throw new Error(`${where}: part ${String(at)} is not on the page`);
        expect([box.x >= 0, box.x + box.width <= 280], `${where}: part ${String(at)} is all in sight`).toEqual([true, true]);
      }
    };
    for (const text of ["normal text", "the largest text"]) {
      await page.evaluate("location.hash = '#project/garden'");
      await page.getByRole("button", { name: "Select threads", exact: true }).click();
      await page.getByRole("checkbox", { name: "Select all", exact: true }).click();
      await fits(text, page.locator(".pg-selection > [role=checkbox]"), page.getByRole("button", { name: "Archive 5 threads", exact: true }), page.getByRole("button", { name: "Open The compost heap", exact: true }));
      await page.getByRole("button", { name: "Cancel selecting", exact: true }).click();
      await fits(text, page.getByRole("list", { name: "Threads" }).getByRole("button", { name: "Options for The compost heap", exact: true }));
      await page.evaluate("location.hash = '#activity/wakes'");
      await expect(page.getByRole("list", { name: "Wakes" })).toBeVisible();
      await fits(text, page.getByRole("combobox", { name: "Project" }), page.getByRole("button", { name: "Open Bed three is dry", exact: true }));
      await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
      await page.reload();
      await expect(page.getByRole("list", { name: "Wakes" })).toBeVisible();
    }
    await finish();
  });
});

test("projects are sorted by a click on a column's heading, and on a phone, which has no headings, from a menu, kept in both", async ({ page, browser, baseURL }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  for (const name of ["Homepage", "Saltmarsh", "Cyrodiil"]) await createProject(page, name);
  await startThreadIn(page, "Homepage", "the front page");
  await openProjects(page);
  const names = page.locator(".pj-name");
  await expect(names).toHaveText(["Homepage", "Cyrodiil", "Saltmarsh"]);
  await expect(page.locator(".pj-sort")).toBeHidden();
  const heading = page.getByRole("columnheader", { name: "Project", exact: true });
  await saved(page, async () => { await heading.getByRole("button").click(); });
  await expect(names).toHaveText(["Cyrodiil", "Homepage", "Saltmarsh"]);
  await expect(heading).toHaveAttribute("aria-sort", "ascending");
  const phone = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const held = await phone.newPage();
  await held.goto("/workspace/wren/main#projects");
  await held.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await held.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(held.locator(".pj-name"), "the order comes along").toHaveText(["Cyrodiil", "Homepage", "Saltmarsh"]);
  await expect(held.locator(".pj-head")).toBeHidden();
  await held.getByRole("button", { name: "Sorted by Project, ascending" }).tap();
  await saved(held, async () => { await held.getByRole("menuitem", { name: "Project", exact: true }).tap(); });
  await expect(held.locator(".pj-name")).toHaveText(["Saltmarsh", "Homepage", "Cyrodiil"]);
  await phone.close();
  await finish();
});

test("on a phone a tap on the project's name in a thread's row opens the thread, whose top bar opens the project and the folder, and the folder can be pinned", async ({ page, browser, baseURL }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  await openProjects(page);
  await moveToFolder(page, "Saltmarsh", "stories");
  const phone = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const held = await phone.newPage();
  await held.goto("/workspace/wren/main");
  await held.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await held.getByRole("button", { name: "Sign in", exact: true }).click();
  const openSidebar = async () => { await held.getByRole("button", { name: /^Open sidebar/ }).tap(); };
  await openSidebar();
  const list = held.locator(".sidebar-list");
  await list.locator(".row-project-name", { hasText: "Saltmarsh" }).tap();
  await expect(held.locator(".topbar-thread")).toHaveText("the tide is out");
  const crumbs = held.locator(".topbar-crumb");
  await expect(crumbs).toHaveText(["stories", "Saltmarsh"]);
  await crumbs.nth(1).tap();
  await expect(held.getByRole("heading", { name: "Saltmarsh", level: 1 })).toBeVisible();
  await held.goBack();
  await crumbs.first().tap();
  await expect(held.locator(".pj-name")).toHaveText(["Saltmarsh"]);
  await saved(held, async () => { await held.getByRole("button", { name: "Pin folder stories to the sidebar" }).tap(); });
  await openSidebar();
  await expect(list.locator(".thread-group-name").first()).toHaveText("Pinned");
  const pinned = list.locator(".project-item").first();
  await expect(pinned).toHaveText("stories1 project");
  await expect(pinned).toHaveAttribute("aria-current", "page");
  await phone.close();
  await finish();
});

test("a thread and its project with names of an ordinary length are both shown in full in the sidebar", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Allotment and greenhouse");
  await startThreadIn(page, "Allotment and greenhouse", "Planning the raised beds");
  const row = page.locator(".sidebar-list .thread-row").first();
  for (const [part, text] of [[".sidebar-name", "Planning the raised beds"], [".row-project-name", "Allotment and greenhouse"]] as const) {
    await expect(row.locator(part)).toHaveText(text);
    expect(await row.locator(part).evaluate((name: { scrollWidth: number; clientWidth: number }) => name.scrollWidth - name.clientWidth), `${text} is not cut`).toBe(0);
  }
  await finish();
});

test("the sidebar is one list by last message until Group by project is ticked, which puts each thread under its project, keeps that after a reload, and unticked brings the list back", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  const list = page.locator(".sidebar-list");
  const headings = list.locator(".thread-group-name");
  const rows = list.locator(".thread-row .sidebar-name");
  await expect(headings).toHaveText(["Recent"]);
  await expect(rows).toHaveText(["the tide is out", "main"]);
  await expect(list.locator(".thread-row").first().locator(".row-project"), "a thread in a project says which").toHaveText("In Saltmarsh");
  await expect(list.locator(".thread-row").last().locator(".row-project")).toHaveCount(0);
  await openProjects(page);
  await page.getByRole("button", { name: "Options for Saltmarsh", exact: true }).click();
  await page.getByRole("menuitem", { name: "Pin to sidebar", exact: true }).click();
  await expect(list.locator(".project-row .row-time")).toHaveText("1 thread");
  const heights = await list.locator(".thread-row, .project-row").evaluateAll((all: { getBoundingClientRect: () => { height: number } }[]) => all.map((row) => row.getBoundingClientRect().height));
  expect(new Set(heights).size, "a row is as tall in a project as in none, and so is a pinned project").toBe(1);
  await list.getByRole("button", { name: "Options for Saltmarsh", exact: true }).click();
  await page.getByRole("menuitem", { name: "Unpin", exact: true }).click();
  await expect(headings).toHaveText(["Recent"]);
  await list.locator(".row-project").click();
  await expect(page.locator(".topbar-thread"), "clicking the project's name in a thread's row opens the thread").toHaveText("the tide is out");
  await list.getByRole("button", { name: "Options for the tide is out", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open project", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Saltmarsh", level: 1 }), "its menu opens the project").toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(page.locator(".project-choice"), "the shortcut starts a thread in the project it is pressed in").toHaveText("Saltmarsh");
  await list.locator(".thread-row", { hasText: "the tide is out" }).locator(".sidebar-name").click();
  await expect(page.locator(".topbar-thread")).toHaveText("the tide is out");
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(page.locator(".project-choice"), "and from inside one of its threads").toHaveText("Saltmarsh");
  await list.locator(".thread-row", { hasText: "main" }).click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(page.locator(".project-choice"), "but not from a thread in none").toHaveText("Choose a project");
  await groupByProject(page, true);
  await expect(headings).toHaveText(["Projects"]);
  await expect(rows, "a project with one thread has it under it").toHaveText(["the tide is out", "main"]);
  await expect(list.locator(".project-item .sidebar-name")).toHaveText(["Saltmarsh", "No project"]);
  await page.reload();
  await connected(page);
  await expect(rows, "it stays ticked").toHaveText(["the tide is out", "main"]);
  await startThreadIn(page, "Saltmarsh", "the road north");
  await expect(rows, "with a second thread it has them under it").toHaveText(["the road north", "the tide is out", "main"]);
  await expect(list.locator(".project-item")).toHaveText(["Saltmarsh", "No project"]);
  await page.getByRole("button", { name: "Sidebar view", exact: true }).click();
  const [menu, sidebar] = [await page.getByRole("menu", { name: "Sidebar view" }).boundingBox(), await page.locator("aside.sidebar").boundingBox()];
  if (menu === null || sidebar === null) throw new Error("the menu or the sidebar is not on the page");
  expect(menu.x, "the menu opens inside the sidebar").toBeGreaterThanOrEqual(sidebar.x);
  expect(menu.x + menu.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
  await page.keyboard.press("Escape");
  await groupByProject(page, false);
  await expect(headings).toHaveText(["Recent"]);
  await expect(rows).toHaveText(["the road north", "the tide is out", "main"]);
  await finish();
});

async function leftOf(part: Locator): Promise<number> {
  const box = await part.boundingBox();
  if (box === null) throw new Error("a part of the row is not on the page");
  return Math.round(box.x);
}

async function saved(page: Page, work: () => Promise<void>): Promise<void> {
  const answered = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await work();
  expect((await answered).ok()).toBe(true);
}

test("by project, every row's icon and name line up whether it has threads, one or none, a thread's name sits under its project's, a pin or a mark stays put under the pointer, and only the open thread looks selected", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  for (const name of ["Saltmarsh", "Cyrodiil", "Homepage"]) await createProject(page, name);
  await openProjects(page);
  for (const name of ["Cyrodiil", "Saltmarsh"]) await page.getByRole("button", { name: `Pin ${name} to the sidebar`, exact: true }).click();
  await startThreadIn(page, "Homepage", "a new colour");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  await startThreadIn(page, "Saltmarsh", "the road north");
  await groupByProject(page, true);
  const list = page.locator(".sidebar-list");
  const project = (name: string) => list.locator(".project-row", { hasText: name });
  const only = project("Homepage");
  const thread = list.locator(".thread-row", { hasText: "the road north" });
  await page.mouse.move(900, 500);
  await expect(project("Cyrodiil")).toContainText("0 threads");
  for (const part of [".sidebar-icon", ".sidebar-name"]) {
    const left = await leftOf(project("Saltmarsh").locator(part).first());
    expect(await leftOf(project("Cyrodiil").locator(part).first()), `${part} of a project without threads`).toBe(left);
    expect(await leftOf(only.locator(part).first()), `${part} of a project with one`).toBe(left);
  }
  expect(await leftOf(thread.locator(".sidebar-name")), "a thread's name under its project's name").toBe(await leftOf(project("Saltmarsh").locator(".sidebar-name")));
  await expect(thread.locator(".sidebar-item")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(project("Saltmarsh").locator(".project-item"), "its project doesn't look selected").toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const toggle = project("Saltmarsh").locator(".project-toggle");
  const [icon, pin] = [project("Saltmarsh").locator(".sidebar-icon").first(), project("Saltmarsh").locator(".sidebar-icon").last()];
  await expect(toggle).toHaveCSS("opacity", "0");
  await expect(icon).toBeVisible();
  await expect(pin, "an open pinned project shows its pin").toBeVisible();
  await project("Saltmarsh").hover();
  await expect(toggle, "the arrow takes the icon's place").toHaveCSS("opacity", "1");
  await expect(icon).toBeHidden();

  const phone = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const held = await phone.newPage();
  await held.goto("/workspace/wren/main");
  await held.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await held.getByRole("button", { name: "Sign in", exact: true }).click();
  await held.getByRole("button", { name: /^Open sidebar/ }).click();
  const arrow = held.locator(".project-row", { hasText: "Saltmarsh" }).locator(".project-toggle");
  const inside = held.getByRole("group", { name: "Saltmarsh threads" });
  await expect(arrow, "a touch screen has no hover to show the arrow").toHaveCSS("opacity", "1");
  await saved(held, async () => { await arrow.tap(); });
  await expect(inside).toHaveCount(0);
  await saved(held, async () => { await arrow.tap(); });
  await expect(inside).toHaveCount(1);
  await phone.close();

  await list.locator(".thread-row", { hasText: "main" }).locator(".sidebar-item").click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto("/workspace/wren/main");
  await other.locator(".thread-row", { hasText: "the road north" }).locator(".sidebar-item").click();
  await send(other, "written from another tab");
  await other.close();
  await page.getByRole("button", { name: "Collapse Saltmarsh threads" }).click();
  const marks = [project("Saltmarsh").locator(".unread-dot"), pin];
  await expect(project("Saltmarsh").locator(".unread-dot")).toBeVisible();
  await expect(pin, "a folded one too").toBeVisible();
  await page.mouse.move(900, 500);
  const places = async () => await Promise.all(marks.map(async (mark) => await leftOf(mark)));
  const still = await places();
  const count = project("Saltmarsh").locator(".row-time");
  const counted = await count.boundingBox();
  await expect(count).toHaveText("2 threads");
  await project("Saltmarsh").hover();
  expect(await places(), "its marks stay where they were").toEqual(still);
  const more = await project("Saltmarsh").locator(".thread-more").boundingBox();
  if (counted === null || more === null) throw new Error("the count or the options button is not on the page");
  expect(more.x, "the options button comes where the count was").toBeGreaterThanOrEqual(counted.x);
  await expect(count).toBeHidden();
  await list.locator(".thread-row", { hasText: "main" }).hover();
  await expect(project("Saltmarsh").locator(".thread-more"), "a row clicked earlier lets go of its button").toHaveCSS("opacity", "0");
  await finish();
});

test("a project's threads fold away while one of them is open, the project is then the row that looks selected, and they stay folded after a reload and in another browser", async ({ page, browser, baseURL }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  await startThreadIn(page, "Saltmarsh", "the road north");
  await groupByProject(page, true);
  const inside = (where: Page) => where.getByRole("group", { name: "Saltmarsh threads" }).locator(".thread-row");
  const row = (where: Page) => where.locator(".sidebar-list .project-item", { hasText: "Saltmarsh" });
  await expect(inside(page)).toHaveCount(2);
  await saved(page, async () => { await page.getByRole("button", { name: "Collapse Saltmarsh threads" }).click(); });
  const folded = async (where: Page) => {
    await expect(where.getByRole("button", { name: "Expand Saltmarsh threads" })).toBeVisible();
    await expect(inside(where)).toHaveCount(0);
    await expect(row(where)).toHaveAttribute("aria-current", "page");
    await expect(row(where)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  };
  await folded(page);
  await page.reload();
  await connected(page);
  await expect(page.locator("article.message.assistant")).toContainText("the road north");
  await folded(page);

  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "" });
  const second = await elsewhere.newPage();
  await signIn(second, new URL(page.url()).pathname);
  await folded(second);
  await elsewhere.close();

  await page.getByRole("button", { name: "Expand Saltmarsh threads" }).click();
  await expect(inside(page)).toHaveCount(2);
  await page.mouse.move(900, 500);
  await expect(row(page)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await finish();
});

test("a reminder's long note and command stay inside its card on the project's page, at full width and on a phone", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Homepage");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await page.getByRole("button", { name: "New reminder", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New reminder" });
  await dialog.getByLabel("Note").fill("look over the site and write only if something on it needs the user to know. ".repeat(4));
  await dialog.getByLabel("Project").selectOption({ label: "Homepage" });
  await dialog.getByLabel("Repeats every").fill("10m");
  await dialog.locator("label", { hasText: /^Check/ }).locator("input").fill("/home/wren/projects/homepage/maintenance/maintenance-of-the-site --only homepage");
  await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(dialog).toBeHidden();
  await openProject(page, "Homepage");
  const card = page.getByRole("list", { name: "Reminders" });
  const inside = async (where: string) => {
    const [around, note, code] = await Promise.all([card.boundingBox(), card.locator(".act-note").boundingBox(), card.locator("code").boundingBox()]);
    if (around === null || note === null || code === null) throw new Error("the reminder is not on the page");
    expect(code.x + code.width, `${where}: the command ends inside the card`).toBeLessThanOrEqual(around.x + around.width);
    expect(note.width, `${where}: the note has the card's width to itself`).toBeGreaterThan(around.width * 0.85);
  };
  await inside("beside the project's context");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".shell"), "the page has taken its phone layout").toHaveAttribute("data-layout", "mobile");
  await inside("phone");
  await finish();
});

interface Measured { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number }

test("the Projects page keeps each project's name, what runs in it, its age and its buttons inside its row, in columns at full width and in two lines in a narrow window and on the narrowest phone, at the largest text too", async ({ page }) => {
  const finish = await watchPage(page);
  const long = "An extraordinarily long project name for the garden, its beds and all its paths!";
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await createProject(page, long);
  await openProjects(page);
  await moveToFolder(page, long, "a folder whose name runs on past its row");
  await startThreadIn(page, long, "the road north");
  await page.evaluate("location.hash = '#projects'");
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  const row = rowOf(page, long);
  const laidOut = async (where: string, columns: boolean) => {
    expect(await page.locator(".pg-scroll").evaluate((box: Measured) => box.scrollWidth - box.clientWidth), `${where}: nothing reaches past the page`).toBe(0);
    const edges = async (part: Locator) => { const box = await part.boundingBox(); if (box === null) throw new Error(`${where}: a part of the row is not on the page`); return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height }; };
    const around = await edges(row);
    const shown = [row.locator(".pj-name"), ...(columns ? [row.locator(".pj-cell").first(), row.locator(".pj-cell").last()] : []), row.locator(".pj-when"), row.getByRole("button", { name: /^Options for / })];
    const parts = await Promise.all(shown.map(edges));
    for (const [index, part] of parts.entries()) {
      expect(part.left, `${where}: part ${String(index)} starts inside the row`).toBeGreaterThanOrEqual(around.left);
      expect(part.right, `${where}: part ${String(index)} ends inside the row`).toBeLessThanOrEqual(around.right);
      const next = parts[index + 1];
      if (next !== undefined) expect(part.right, `${where}: part ${String(index)} ends before the next starts`).toBeLessThanOrEqual(next.left + 0.5);
    }
    const [name] = parts;
    expect((name?.right ?? 0) - (name?.left ?? 0), `${where}: the name has room`).toBeGreaterThan(60);
    await expect(row.locator(".pj-meta")).toBeVisible({ visible: !columns });
    if (!columns) expect((await edges(row.locator(".pj-meta"))).top, `${where}: the second line is under the name`).toBeGreaterThanOrEqual((name?.bottom ?? 0) - 1);
    await expect(row).toContainText("1 thread");
  };
  await laidOut("full width", true);
  await page.setViewportSize({ width: 870, height: 800 });
  await laidOut("the narrowest desktop", false);
  await page.setViewportSize({ width: 280, height: 653 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "mobile");
  await laidOut("the narrowest phone", false);
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(row).toBeVisible();
  await laidOut("the narrowest phone at the largest text", false);
  await row.getByRole("button", { name: /^Options for / }).click();
  const menu = await page.getByRole("menu", { name: `Options for ${long}` }).boundingBox();
  if (menu === null) throw new Error("the menu is not on the page");
  expect([menu.x >= 0, menu.x + menu.width <= 280], "the menu opens inside the screen").toEqual([true, true]);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "desktop");
  await laidOut("full width at the largest text", true);
  await finish();
});

test("a reply shows in another browser's sidebar while it is being written: on its thread, on its project when that is folded, and nowhere once it is stopped", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  await startThreadIn(page, "Saltmarsh", "the road north");

  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 1280, height: 860 } });
  const other = await elsewhere.newPage();
  await signIn(other, "/workspace/wren/main");
  const list = other.locator(".sidebar-list");
  const spinner = list.locator(".spinner");
  const thread = list.locator(".thread-row", { hasText: "the road north" });
  await expect(thread).toHaveCount(1);
  await expect(spinner).toHaveCount(0);
  await page.getByLabel("Message", { exact: true }).fill("hold this request");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(thread.locator(".spinner")).toBeVisible();
  await expect(spinner, "only its own row").toHaveCount(1);
  await expect(page.locator(".sidebar-list .thread-row", { hasText: "the road north" }).locator(".spinner"), "the browser that asked shows it on its open thread").toBeVisible();

  await other.reload();
  await expect(thread.locator(".spinner"), "a page opened while it is running asks what is").toBeVisible();
  await groupByProject(other, true);
  await expect(thread.locator(".spinner")).toBeVisible();
  await other.getByRole("button", { name: "Collapse Saltmarsh threads" }).click();
  const project = list.locator(".project-item", { hasText: "Saltmarsh" });
  await expect(project.locator(".spinner")).toBeVisible();
  await other.mouse.move(900, 500);
  const spinning = await leftOf(project.locator(".sidebar-replying"));
  await project.hover();
  expect(await leftOf(project.locator(".sidebar-replying")), "hovering doesn't move it").toBe(spinning);

  await page.getByRole("button", { name: /^Stop/ }).click();
  await expect(spinner).toHaveCount(0);
  await expect(page.locator(".sidebar-list .spinner")).toHaveCount(0);
  await elsewhere.close();
  await finish();
});

test("a thread being compacted shows it in another browser, in the sidebar, the palette and the thread itself, until the handover is written", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await page.getByLabel("Message", { exact: true }).fill("light the lamp");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(page.locator("article.message.assistant")).toHaveCount(1);

  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 1280, height: 860 } });
  const other = await elsewhere.newPage();
  await signIn(other, "/workspace/wren/main");
  const mark = other.locator(".sidebar-list .thread-row .sidebar-replying");
  await expect(other.locator(".sidebar-list .thread-row")).toHaveCount(1);
  await expect(mark).toHaveCount(0);
  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Compact…" }).click();
  const dialog = page.getByRole("dialog", { name: "Compact thread" });
  await dialog.getByLabel("Focus").fill("wait to be told");
  await dialog.getByLabel("Turns to keep").fill("0");
  await dialog.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(mark).toHaveText("(compacting)");
  const banner = other.getByText("Compacting thread: wren is writing the handover.");
  await expect(banner).toBeVisible();
  await other.reload();
  await expect(mark, "a page opened while it is being compacted asks what is running").toHaveText("(compacting)");
  await expect(banner).toBeVisible();

  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await page.getByLabel("Message", { exact: true }).fill("hold this request");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(mark).toHaveCount(2);
  await other.keyboard.press("ControlOrMeta+k");
  const palette = other.getByRole("dialog", { name: "Command palette" });
  await expect(palette.locator(".palette-item .sidebar-replying"), "the new thread; the open one is found by searching").toHaveText(["(replying)"]);
  await palette.getByLabel("Search commands").fill("main");
  await expect(palette.locator(".palette-item").filter({ hasText: "current" }).locator(".sidebar-replying")).toHaveText("(compacting)");
  await other.keyboard.press("Escape");

  await page.getByRole("button", { name: /^Stop/ }).click();
  await expect(mark).toHaveText(["(compacting)"]);
  await expect(page.getByRole("button", { name: "Send", exact: true }), "this browser has seen its reply end too").toBeVisible();
  await page.getByLabel("Message", { exact: true }).fill("finish the handover");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(mark).toHaveCount(0);
  await expect(banner).toBeHidden();
  await expect(other.locator(".handover-card"), "the other browser is left on the compacted thread, not the old one").toHaveCount(1);
  await expect(other.locator("article.message")).toHaveCount(0);
  await elsewhere.close();
  await finish();
});
