import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createProject, PASSWORD, send, signIn, watchPage } from "./helpers.ts";

async function moveToFolder(page: Page, project: string, folder: string): Promise<void> {
  await page.locator(".sidebar-list .project-row", { hasText: project }).hover();
  await page.getByRole("button", { name: `Options for ${project}`, exact: true }).click();
  await page.getByRole("menuitem", { name: /^Move to (another )?folder…$/ }).click();
  const dialog = page.getByRole("dialog", { name: `Move ${project}` });
  await dialog.getByLabel("Folder").fill(folder);
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("projects are filed into folders from the sidebar, a folder is shut until opened, and stays open after a reload", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  for (const name of ["Saltmarsh", "Cyrodiil", "Homepage"]) await createProject(page, name);
  const list = page.locator(".sidebar-list");
  await moveToFolder(page, "Saltmarsh", "rp");
  await moveToFolder(page, "Cyrodiil", "RP");
  const folder = list.locator(".folder-item", { hasText: "rp" });
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await expect(list.locator(".folder-item")).toHaveCount(1);
  await expect(list.locator(".project-item")).toHaveText(["Homepage"]);
  await folder.click();
  await expect(list.locator(".project-item")).toHaveText(["Saltmarsh", "Cyrodiil", "Homepage"]);
  await expect(page.getByRole("heading", { name: "Homepage", level: 1 })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(list.locator(".folder-item", { hasText: "rp" })).toHaveAttribute("aria-expanded", "true");
  await list.locator(".project-item", { hasText: "Saltmarsh" }).click();
  await expect(page.locator(".topbar-title")).toContainText("rp");
  await finish();
});

test("unticking Group by project lists a project's threads by date with the rest, keeps that after a reload, and ticking it brings the projects back", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the tide is out");
  const list = page.locator(".sidebar-list");
  const headings = list.locator(".thread-group-name");
  const row = list.locator(".thread-row", { hasText: "the tide is out" });
  await expect(headings.first()).toHaveText("Projects");
  const group = page.getByRole("menuitemcheckbox", { name: "Group by project", exact: true });
  const openView = async () => { await page.getByRole("button", { name: "Sidebar view", exact: true }).click(); };
  await openView();
  await expect(group).toHaveAttribute("aria-checked", "true");
  await saved(page, async () => { await group.click(); });
  await expect(headings).toHaveText(["Today"]);
  await expect(list.locator(".project-item")).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(row).toHaveCount(1);
  await expect(list.locator(".project-item"), "it stays unticked").toHaveCount(0);
  await openView();
  const [menu, sidebar] = [await page.getByRole("menu", { name: "Sidebar view" }).boundingBox(), await page.locator("aside.sidebar").boundingBox()];
  if (menu === null || sidebar === null) throw new Error("the menu or the sidebar is not on the page");
  expect(menu.x, "the menu opens inside the sidebar").toBeGreaterThanOrEqual(sidebar.x);
  expect(menu.x + menu.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
  await group.click();
  await expect(list.locator(".project-item")).toHaveText(["Saltmarsh"]);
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

async function startThreadIn(page: Page, project: string, message: string): Promise<void> {
  await page.locator(".sidebar-list .project-item", { hasText: project }).click();
  await page.getByRole("button", { name: `New thread in ${project}`, exact: true }).click();
  await send(page, message);
}

test("a project keeps its place whether or not it has threads, its threads line up with its name, hovering a folder moves none of its marks, and only the open thread looks selected", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  for (const name of ["Saltmarsh", "Cyrodiil"]) { await createProject(page, name); await moveToFolder(page, name, "rp"); }
  const list = page.locator(".sidebar-list");
  const folder = list.locator(".folder-item", { hasText: "rp" });
  const project = (name: string) => list.locator(".project-row", { hasText: name });
  await folder.click();
  await startThreadIn(page, "Saltmarsh", "the road north");
  const thread = list.locator(".project-threads .thread-row");
  await page.mouse.move(900, 500);
  for (const part of [".sidebar-icon", ".sidebar-name"]) expect(await leftOf(project("Saltmarsh").locator(part)), `${part} of a project with threads and one without`).toBe(await leftOf(project("Cyrodiil").locator(part)));
  expect(await leftOf(thread.locator(".sidebar-name")), "a thread's name under its project's name").toBe(await leftOf(project("Saltmarsh").locator(".sidebar-name")));
  expect(await leftOf(project("Cyrodiil").locator(".sidebar-icon")), "a project is further in than its folder").toBeGreaterThan(await leftOf(folder.locator(".sidebar-icon")));
  await expect(thread.locator(".sidebar-item")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(project("Saltmarsh").locator(".project-item"), "its project is marked by its name alone").toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(project("Saltmarsh").locator(".project-toggle")).toHaveCSS("opacity", "0");
  await project("Saltmarsh").hover();
  await expect(project("Saltmarsh").locator(".project-toggle"), "the arrow takes the icon's place").toHaveCSS("opacity", "1");
  await expect(project("Saltmarsh").locator(".sidebar-icon")).toBeHidden();

  const phone = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const held = await phone.newPage();
  await held.goto("/workspace/wren/main");
  await held.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await held.getByRole("button", { name: "Sign in", exact: true }).click();
  await held.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect(held.locator(".folder-item", { hasText: "rp" })).toHaveAttribute("aria-expanded", "true");
  await expect(held.locator(".project-toggle"), "a touch screen has no hover to show the arrow").toHaveCSS("opacity", "1");
  await saved(held, async () => { await held.locator(".project-toggle").tap(); });
  await expect(held.locator(".project-threads")).toHaveCount(0);
  await saved(held, async () => { await held.locator(".project-toggle").tap(); });
  await expect(held.locator(".project-threads")).toHaveCount(1);
  await phone.close();

  await list.locator(".thread-row", { hasText: "main" }).locator(".sidebar-item").click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto("/workspace/wren/main");
  await other.locator(".sidebar-list .project-threads .sidebar-item").click();
  await send(other, "written from another tab");
  await other.close();
  await folder.click();
  await expect(folder.locator(".unread-dot")).toBeVisible();
  await page.mouse.move(900, 500);
  const dot = await leftOf(folder.locator(".unread-dot"));
  const count = await leftOf(folder.locator(".sidebar-count"));
  await folder.hover();
  expect(await leftOf(folder.locator(".unread-dot")), "the dot stays where it was").toBe(dot);
  expect(await leftOf(list.locator(".folder-row .thread-more")), "the options button takes the count's place").toBe(count);
  await expect(folder.locator(".sidebar-count")).toBeHidden();
  await list.locator(".thread-row", { hasText: "main" }).hover();
  await expect(list.locator(".folder-row .thread-more"), "a row clicked earlier lets go of its button").toHaveCSS("opacity", "0");
  await finish();
});

test("a project's threads fold away while one of them is open, the project is then the row that looks selected, and they stay folded after a reload and in another browser", async ({ page, browser, baseURL }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await startThreadIn(page, "Saltmarsh", "the road north");
  const list = page.locator(".sidebar-list");
  const project = list.locator(".project-item", { hasText: "Saltmarsh" });
  await expect(list.locator(".project-threads .thread-row")).toHaveCount(1);
  await saved(page, async () => { await page.getByRole("button", { name: "Collapse Saltmarsh threads" }).click(); });
  const folded = async (where: Page) => {
    const rows = where.locator(".sidebar-list");
    await expect(where.getByRole("button", { name: "Expand Saltmarsh threads" })).toBeVisible();
    await expect(rows.locator(".project-threads")).toHaveCount(0);
    await expect(rows.locator(".project-item")).toHaveAttribute("aria-current", "page");
    await expect(rows.locator(".project-item")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  };
  await folded(page);
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.locator("article.message.assistant")).toContainText("the road north");
  await folded(page);

  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "" });
  const second = await elsewhere.newPage();
  await signIn(second, new URL(page.url()).pathname);
  await folded(second);
  await elsewhere.close();

  await page.getByRole("button", { name: "Expand Saltmarsh threads" }).click();
  await expect(list.locator(".project-threads .thread-row")).toHaveCount(1);
  await page.mouse.move(900, 500);
  await expect(project).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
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
  await page.locator(".sidebar-list .project-item").click();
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

test("a reply shows in another browser's sidebar while it is being written: on its thread, on its project when folded, on its folder when shut, and nowhere once it is stopped", async ({ page, browser, baseURL }) => {
  test.setTimeout(90_000);
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await createProject(page, "Saltmarsh");
  await moveToFolder(page, "Saltmarsh", "rp");
  await page.locator(".folder-item").click();
  await startThreadIn(page, "Saltmarsh", "the road north");

  const elsewhere = await browser.newContext({ baseURL: baseURL ?? "", viewport: { width: 1280, height: 860 } });
  const other = await elsewhere.newPage();
  await signIn(other, "/workspace/wren/main");
  const list = other.locator(".sidebar-list");
  const spinner = list.locator(".spinner");
  const thread = list.locator(".project-threads .thread-row");
  await expect(thread).toHaveCount(1);
  await expect(spinner).toHaveCount(0);
  await page.getByLabel("Message", { exact: true }).fill("hold this request");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(thread.locator(".spinner")).toBeVisible();
  await expect(spinner, "only its own row").toHaveCount(1);
  await expect(page.locator(".project-threads .thread-row .spinner"), "the browser that asked shows it on its open thread").toBeVisible();

  await other.reload();
  await expect(thread.locator(".spinner"), "a page opened while it is running asks what is").toBeVisible();
  await other.getByRole("button", { name: "Collapse Saltmarsh threads" }).click();
  await expect(list.locator(".project-item .spinner")).toBeVisible();
  await list.locator(".folder-item").click();
  await expect(list.locator(".folder-item .spinner")).toBeVisible();
  await other.mouse.move(900, 500);
  const spinning = await leftOf(list.locator(".folder-item .sidebar-replying"));
  await list.locator(".folder-item").hover();
  expect(await leftOf(list.locator(".folder-item .sidebar-replying")), "hovering doesn't move it").toBe(spinning);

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
  await page.getByLabel("Message", { exact: true }).fill("finish the handover");
  await page.getByLabel("Message", { exact: true }).press("Enter");
  await expect(mark).toHaveCount(0);
  await expect(banner).toBeHidden();
  await expect(other.locator(".handover-card"), "the other browser is left on the compacted thread, not the old one").toHaveCount(1);
  await expect(other.locator("article.message")).toHaveCount(0);
  await elsewhere.close();
  await finish();
});
