import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createThread, openProjects, send, signIn, watchPage } from "./helpers.ts";

const box = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const row = (page: Page, name: string) => page.locator(".thread-row .sidebar-item", { hasText: name });
const selected = (page: Page) => page.locator("article.message:focus");
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });

test("closing a menu, a dialog or an edit leaves the keys where they were, so typing goes on", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await send(page, "First");
  for (const [keys, name] of [["Control+k", "Command palette"], ["Alt+m", "Choose a model"], ["F2", "Edit thread"], ["F1", "Keyboard shortcuts"], ["Control+Shift+k", "Characters"]] as const) {
    await page.keyboard.press(keys);
    await expect(dialog(page, name)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page, name)).toBeHidden();
    await expect(box(page), name).toBeFocused();
  }
  await page.keyboard.press("Alt+m");
  await expect(dialog(page, "Choose a model").getByRole("radiogroup", { name: "Reasoning effort" })).toBeVisible();
  const low = dialog(page, "Choose a model").getByRole("radio", { name: "low", exact: true });
  await low.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(dialog(page, "Choose a model")).toBeHidden();
  await expect(page.locator(".model-chip .chip-effort")).toHaveText("medium");
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("textbox", { name: "Edit message" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("Second");
  await expect(box(page)).toHaveValue("Second");
  await page.locator(".transcript").click({ position: { x: 5, y: 5 } });
  await expect(box(page)).not.toBeFocused();
  await page.keyboard.type("s and thirds");
  await expect(box(page), "a letter typed elsewhere is not lost").toHaveValue("Seconds and thirds");
  await finish();
});

test("a message is selected, quoted, edited and deleted from the keyboard", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "heron");
  for (const text of ["One", "Two", "Three"]) await send(page, text);
  await page.keyboard.press("Escape");
  await expect(selected(page)).toContainText("Three");
  await expect(selected(page)).toHaveClass(/assistant/);
  await expect(page.locator(".message-hints")).toBeVisible();
  for (let step = 0; step < 4; step += 1) await page.keyboard.press("k");
  await expect(selected(page)).toContainText("One");
  await page.keyboard.press("j");
  await expect(selected(page)).toHaveClass(/user/);
  await expect(selected(page)).toContainText("Two");
  await page.keyboard.press("e");
  const edit = page.getByRole("textbox", { name: "Edit message" });
  await expect(edit).toBeFocused();
  await edit.fill("Two and a half");
  await page.keyboard.press("Control+Enter");
  await expect(edit).toBeHidden();
  await expect(selected(page)).toContainText("Two and a half");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await expect(page.locator("article.message", { hasText: "Two and a half" })).toHaveCount(0);
  await expect(selected(page), "the next one is selected in its place").toHaveCount(1);
  await page.keyboard.press("q");
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue(/^> /);
  await expect(page.locator(".message-hints")).toBeHidden();
  await finish();
});

test("the sidebar is gone through with the arrow keys, and a row keeps the focus as its thread is pinned and archived", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "finch");
  for (const name of ["seeds", "nests"]) await createThread(page, "finch", name);
  await page.keyboard.press("Alt+t");
  await expect(row(page, "nests")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "seeds")).toBeFocused();
  await page.keyboard.press("Alt+p");
  await expect(page.getByRole("group", { name: "Pinned" }).locator(".thread-row")).toHaveCount(1);
  await expect(row(page, "seeds"), "it moved up the list").toBeFocused();
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("Escape");
  await expect(row(page, "seeds")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".topbar-thread")).toHaveText("seeds");
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("Alt+t");
  for (const key of ["ArrowDown", "ArrowLeft", "ArrowRight", "ArrowDown"]) await page.keyboard.press(key);
  await expect(row(page, "nests")).toBeFocused();
  await page.keyboard.press("Alt+a");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(row(page, "nests")).toHaveCount(0);
  await expect(page.locator(".sidebar :focus"), "the keys stay in the sidebar").toHaveCount(1);
  await finish();
});

test("pages and settings are reached, gone through and left without the mouse", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "plover");
  await page.keyboard.press("Control+,");
  const nav = page.locator(".settings-nav");
  await expect(nav.locator(".on")).toBeFocused();
  for (const key of ["ArrowDown", "ArrowDown", "Enter", "ArrowRight", "ArrowRight"]) await page.keyboard.press(key);
  await expect(page).toHaveURL(/#settings\/appearance$/);
  await expect(page.getByRole("radiogroup", { name: "Theme" }).locator(":focus")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(nav.locator(".on")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box(page)).toBeFocused();
  const toThread = async (key: string, name: string) => {
    await page.keyboard.press(key);
    await expect(page.locator(".topbar-thread")).toHaveText(name);
    await expect(page).not.toHaveURL(/#/);
    await expect(box(page)).toBeFocused();
  };
  await openProjects(page);
  await toThread("Alt+ArrowDown", "main");
  await createThread(page, "plover", "Tide pools");
  for (const [key, name] of [["Alt+ArrowDown", "main"], ["Alt+ArrowUp", "Tide pools"]] as const) {
    await page.keyboard.press("Control+,");
    await expect(nav.locator(".on")).toBeFocused();
    await toThread(key, name);
  }
  await finish();
});

test("in Vim mode Esc leaves insert mode, then goes to the thread, and Esc or typing goes back", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "stork");
  await send(page, "Hello");
  await page.evaluate("localStorage.setItem('shore.vim-mode', 'true')");
  await page.reload();
  const editor = page.locator(".vim-composer .cm-content");
  await expect(editor).toBeFocused();
  await page.keyboard.type("abc");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-vim-panel")).toContainText("NORMAL");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(selected(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
  await page.locator(".transcript").focus();
  await page.keyboard.type("def");
  await expect(editor).toHaveText("abcdef");
  await page.locator(".transcript").focus();
  await page.keyboard.press("Control+/");
  await page.keyboard.type("g");
  await expect(editor).toHaveText("abcdefg");
  await finish();
});
