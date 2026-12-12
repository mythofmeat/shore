import type { Locator, Page, WebSocketRoute } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createThread, send, signIn, watchPage } from "./helpers.ts";
import { INTERRUPTED_REPLY_NOTE } from "../../src/engine/interrupted_note.ts";

test("sending clears the message box at once and regenerating replaces the reply in place", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "lumen");
  const box = page.getByLabel("Message", { exact: true });
  await expect(box).toBeFocused();
  await box.fill("Please hold this request");
  await box.press("Enter");
  await expect(page.locator("article.message.user")).toContainText("Please hold this request");
  await expect(box).toHaveValue("");
  await expect(box).toBeEditable();
  await expect(page.locator("article.message.assistant.streaming")).toBeVisible();
  await box.fill("A follow-up typed while waiting");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(box).toHaveValue("A follow-up typed while waiting");
  await expect(page.locator("article.message.user")).toHaveCount(1);

  await box.fill("Answer once, then hold regenerations");
  await box.press("Enter");
  const settled = page.locator("article.message.assistant:not(.streaming)");
  await expect(settled.last()).toContainText("Answer once, then hold regenerations");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await settled.last().hover();
  await settled.last().getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect(page.locator("article.message.assistant.streaming")).toBeVisible();
  await expect(page.locator("article.message.assistant", { hasText: "Answer once, then hold regenerations" })).toHaveCount(0);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator("article.message.assistant.streaming")).toHaveCount(0);
  await expect(settled).toHaveCount(1);
  await expect(settled.last()).toContainText("Answer once, then hold regenerations");
  await check();
});

test("a message whose reply was stopped can be edited and then answered from the browser", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "lumen");
  const box = page.getByLabel("Message", { exact: true });
  const replies = page.locator("article.message.assistant:not(.streaming)");
  await box.fill("A question answered first");
  await box.press("Enter");
  await expect(replies).toContainText("A question answered first");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await box.fill("Please hold this request");
  await box.press("Enter");
  await expect(page.locator("article.message.assistant.streaming")).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await replies.hover();
  await expect(replies.getByRole("button", { name: "Regenerate", exact: true })).toHaveCount(0);
  const mine = page.locator("article.message.user").last();
  await mine.hover();
  await mine.getByRole("button", { name: "Edit", exact: true }).click();
  await mine.getByLabel("Edit message").fill("Edited after stopping");
  await mine.getByRole("button", { name: "Save", exact: true }).click();
  await expect(mine.getByLabel("Edit message")).toHaveCount(0);
  await expect(mine).toContainText("Edited after stopping");
  await mine.hover();
  await mine.getByRole("button", { name: "Generate reply", exact: true }).click();
  await expect(replies.last()).toContainText("Edited after stopping");
  await expect(replies).toHaveCount(2);
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await mine.hover();
  await expect(mine.getByRole("button", { name: "Generate reply", exact: true })).toHaveCount(0);
  await check();
});

test("regenerating, swiping and deleting take the reply's workspace changes with them", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "quill");
  const box = page.getByLabel("Message", { exact: true });
  const settled = page.locator("article.message.assistant:not(.streaming)");
  await box.fill("Run the workspace note fixture");
  await box.press("Enter");
  await expect(settled.last()).toContainText(/Before note-\d+ the notes were \[\]/);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();

  await settled.last().hover();
  await settled.last().getByRole("button", { name: "Regenerate", exact: true }).click();
  const current = page.locator("article.message.assistant").last();
  await expect(current.getByRole("button", { name: /Response 2 \/ 2/ })).toBeVisible();
  await expect(current).toContainText(/Before note-\d+ the notes were \[\]/);
  await current.getByRole("button", { name: "Previous response" }).click();
  await expect(page.getByText("Restored 2 workspace files")).toBeVisible();

  await box.fill("Run the workspace note fixture again");
  await box.press("Enter");
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(settled.last()).toContainText(/the notes were \[reply-\d+\.md\]/);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  const newest = settled.last();
  await newest.hover();
  await newest.getByRole("button", { name: "Delete", exact: true }).click();
  await newest.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Restored 1 workspace file")).toBeVisible();
  await check();
});

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const frameType = (frame: string | Buffer): unknown => { try { return (JSON.parse(frame.toString()) as { type?: unknown }).type; } catch { return undefined; } };
const unconfirmedSends = (page: Page) => page.evaluate("new Promise((resolve, reject) => { const open = indexedDB.open('shore-drafts'); open.onerror = () => reject(open.error); open.onsuccess = () => { const count = open.result.transaction('sending').objectStore('sending').count(); count.onsuccess = () => { open.result.close(); resolve(count.result); }; }; })");

test("reloading between sending and the daemon saving the message never loses it or brings back a saved one", async ({ page }) => {
  const check = await watchPage(page);
  let holdSends = false;
  let hideAcceptance = false;
  let held = () => {};
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => { if (holdSends && frameType(frame) === "message") { held(); return; } server.send(frame); });
    server.onMessage((frame) => { if (!hideAcceptance || frameType(frame) !== "request_accepted") socket.send(frame); });
  });
  await signIn(page);
  await createCharacter(page, "wren");
  const box = page.getByLabel("Message", { exact: true });

  hideAcceptance = true;
  await box.fill("Please hold this request after saving it");
  await box.press("Enter");
  await expect(page.locator("article.message.user")).toContainText("Please hold this request after saving it");
  await expect(box).toHaveValue("");
  expect(await unconfirmedSends(page)).toBe(1);
  await page.reload();
  await expect.poll(() => unconfirmedSends(page)).toBe(0);
  await expect(box).toHaveValue("");
  await expect(page.locator("article.message.user")).toHaveCount(1);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();

  holdSends = true;
  await page.locator('input[type="file"]').setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: PIXEL });
  await expect(page.locator(".attachment")).toHaveCount(1);
  await box.fill("A message the daemon never received");
  const sent = new Promise<void>((resolve) => { held = resolve; });
  await box.press("Enter");
  await sent;
  await expect(box).toHaveValue("");
  await expect(page.locator(".attachment")).toHaveCount(0);
  holdSends = false;
  await page.reload();
  await expect(box).toHaveValue("A message the daemon never received");
  await expect(page.getByRole("button", { name: "Remove pixel.png" })).toBeVisible();
  await expect(page.getByText("Your earlier message to wren wasn’t saved, so it’s back in its message box.")).toBeVisible();
  await expect(page.locator("article.message.user")).toHaveCount(1);
  expect(await unconfirmedSends(page)).toBe(0);

  await box.press("Enter");
  await expect(page.locator("article.message.user").last()).toContainText("A message the daemon never received");
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(page.locator(".attachment")).toHaveCount(0);
  await check();
});

test("a message the daemon saved is never brought back when the thread switches mid-send, the echo comes late and the reply fails", async ({ page }) => {
  const check = await watchPage(page);
  let holding = false;
  let sent: string | undefined;
  const held: (string | Buffer)[] = [];
  const echoes: (string | Buffer)[] = [];
  const rid = (frame: string | Buffer): unknown => (JSON.parse(frame.toString()) as { rid?: unknown }).rid;
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (holding && frameType(frame) === "message") { held.push(frame); sent = String(rid(frame)); return; }
      for (const waiting of held.splice(0)) server.send(waiting);
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (sent !== undefined && frameType(frame) === "new_message") { echoes.push(frame); return; }
      socket.send(frame);
      if (frameType(frame) === "request_finished" && rid(frame) === sent) { sent = undefined; for (const echo of echoes.splice(0)) socket.send(echo); }
    });
  });
  await signIn(page);
  await createCharacter(page, "tern");
  await createThread(page, "tern", "side");

  const box = page.getByLabel("Message", { exact: true });
  await expect(box).toBeFocused();
  holding = true;
  await box.fill("Please fail this reply once it is saved");
  await box.press("Enter");
  await expect.poll(() => held.length).toBe(1);
  holding = false;
  const threads = page.getByRole("navigation", { name: "tern threads" });
  await threads.getByRole("button", { name: "main", exact: true }).click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(page.getByRole("alert").filter({ hasText: "Fixture reply failure" })).toBeVisible();
  await expect.poll(() => unconfirmedSends(page)).toBe(0);

  await threads.getByRole("button", { name: "side", exact: true }).click();
  await expect(page.locator(".topbar-thread")).toHaveText("side");
  await expect(page.locator("article.message.user")).toHaveCount(1);
  await expect(page.locator("article.message.user")).toContainText("Please fail this reply once it is saved");
  await expect(box).toHaveValue("");
  await expect(page.getByText(/Your draft was restored|back in its message box/)).toHaveCount(0);
  await check();
});

test("archiving the open thread takes every tab on it home, closes what was open there and shows the next message", async ({ page, context }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await send(page, "A message for home");
  await createThread(page, "wren", "side");
  await send(page, "A message for the side thread");

  const otherTab = await context.newPage();
  await otherTab.goto("/workspace/wren/side");
  await expect(otherTab.locator("article.message.user")).toContainText("A message for the side thread");
  await otherTab.getByRole("button", { name: "Thread options" }).click();
  await otherTab.getByRole("menuitem", { name: "Compact context…" }).click();
  await expect(otherTab.getByRole("dialog", { name: "Compact context" })).toBeVisible();

  await page.bringToFront();
  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Archive…" }).click();
  const dialog = page.getByRole("dialog", { name: "Archive “side”?" });
  await dialog.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Archived “side”")).toBeVisible();
  await expect(page.getByLabel("Message", { exact: true })).toBeFocused();

  for (const tab of [page, otherTab]) {
    await expect(tab.locator(".topbar-thread")).toHaveText("main");
    await expect(tab).toHaveURL(/\/workspace\/wren\/main$/);
    await expect(tab.getByRole("navigation", { name: "wren threads" }).getByRole("button", { name: "side", exact: true })).toHaveCount(0);
    await expect(tab.locator("dialog[open]")).toHaveCount(0);
    await expect(tab.locator("article.message.user")).toContainText("A message for home");
  }

  await otherTab.bringToFront();
  await send(otherTab, "Typed after archiving");
  await expect(page.locator("article.message.assistant").last()).toContainText("Typed after archiving");
  await check();
});

const savedDraft = (page: Page) => page.evaluate("new Promise((resolve, reject) => { const open = indexedDB.open('shore-drafts'); open.onerror = () => reject(open.error); open.onsuccess = () => { const all = open.result.transaction('drafts').objectStore('drafts').getAll(); all.onsuccess = () => { open.result.close(); resolve(all.result.map((row) => row.text).join('|')); }; }; })");

test("vim mode edits with vim keys, keeps the draft over a reload, attaches pasted images and follows the Enter preference in insert mode", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "vesper");
  await page.evaluate("location.hash = '#settings/keyboard'");
  await page.getByRole("switch", { name: "Vim mode", exact: true }).click();
  await expect(page.getByText("Stop a response, or move focus to the thread, in insert mode (Esc itself switches to normal mode)", { exact: true })).toBeVisible();
  await page.evaluate("location.hash = ''");
  const box = page.getByRole("textbox", { name: "Message", exact: true }).and(page.locator("[contenteditable]"));
  await expect(box).toBeFocused();
  await page.keyboard.type("Ready? first line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  await expect(box).toContainText("second line");
  await page.keyboard.press("Escape");
  await page.keyboard.type("dd");
  await expect(box).toHaveText("Ready? first line");
  await page.keyboard.type("i");
  await page.keyboard.type("Note: ");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(box).toHaveText("Note: Ready? first line");
  await expect(page.locator("article.message.user")).toHaveCount(0);

  await expect.poll(() => savedDraft(page)).toBe("Note: Ready? first line");
  await page.reload();
  await expect(box).toHaveText("Note: Ready? first line");
  await page.evaluate(`{ const transfer = new DataTransfer(); transfer.items.add(new File([Uint8Array.from(atob("${PIXEL.toString("base64")}"), (char) => char.charCodeAt(0))], "pasted.png", { type: "image/png" })); document.getElementById("message-composer").shadowRoot.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true, composed: true })); }`);
  await expect(page.getByRole("button", { name: "Remove pasted.png" })).toBeVisible();
  await expect(box).toHaveText("Note: Ready? first line");
  await expect(box).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("article.message.user")).toContainText("Note: Ready? first line");
  await expect(page.locator(".attachment")).toHaveCount(0);
  await expect(box.locator(".cm-placeholder")).toHaveText("Message vesper");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();

  await page.evaluate("location.hash = '#settings/keyboard'");
  await page.getByRole("switch", { name: "Enter sends", exact: true }).click();
  await page.evaluate("location.hash = ''");
  await expect(box).toBeFocused();
  await page.keyboard.type("two");
  await page.keyboard.press("Enter");
  await page.keyboard.type("lines");
  await expect(box.locator(".cm-line")).toHaveText(["two", "lines"]);
  await expect(page.locator("article.message.user")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(page.locator("article.message.user").last()).toContainText(/two\s*lines/);

  await createThread(page, "vesper", "side");
  await expect(box).toBeFocused();
  await check();
});

test("compacting from the palette starts on Enter and compacts all but the turns asked to be kept", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await send(page, "Compact this turn");
  await send(page, "Keep the recent turn");

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByLabel("Search commands").fill("Compact context");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Compact context" });
  await expect(dialog.getByRole("button", { name: "Compact", exact: true })).toBeFocused();
  await dialog.getByLabel("Turns to keep").fill("1");
  await dialog.getByLabel("Turns to keep").press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator("article.message.user")).toHaveCount(1);
  await expect(page.locator("article.message.user")).toContainText("Keep the recent turn");
  await check();
});

test("a thread's menu changes its settings without opening it, and archiving the open thread lands on home", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "plover");
  await createThread(page, "plover", "side");
  await send(page, "written in side");
  const threads = page.getByRole("navigation", { name: "plover threads" });

  await threads.getByRole("button", { name: "main", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Options for main" });
  await expect(menu.getByRole("menuitem", { name: "Make home" })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Archive…" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await threads.getByRole("button", { name: "main", exact: true }).hover();
  await threads.getByRole("button", { name: "Options for main" }).click();
  await page.getByRole("menuitem", { name: "Thread settings…" }).click();
  const settings = page.getByRole("dialog", { name: "Thread settings" });
  await settings.getByLabel("Label", { exact: true }).fill("Everyday");
  await settings.getByLabel("Compact older turns").selectOption("trim");
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(threads.getByRole("button", { name: "Everyday", exact: true })).toBeVisible();
  await expect(page.locator(".topbar-thread")).toHaveText("side");

  await threads.getByRole("button", { name: "Everyday", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Thread settings…" }).click();
  await expect(settings.getByLabel("Compact older turns")).toHaveValue("trim");
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(settings).toBeHidden();

  await threads.getByRole("button", { name: "side", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive…" }).click();
  const archive = page.getByRole("dialog", { name: "Archive “side”?" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(archive).toBeHidden();
  await expect(page.locator(".topbar-thread")).toHaveText("Everyday");
  await expect(page).toHaveURL(/\/workspace\/plover\/main$/);
  await expect(threads.getByRole("button", { name: "side", exact: true })).toHaveCount(0);
  await send(page, "after the archive");
  await expect(page.locator("article.message.user").last()).toContainText("after the archive");
  await finish();
});

test("favorites sit under home whatever tag is shown, showing a tag narrows the list and stays chosen across a reload, Alt and the arrows follow the list as shown, and a new message in a thread kept out lights the filter", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "marten");
  for (const name of ["first", "second", "third"]) await createThread(page, "marten", name);
  const threads = page.getByRole("navigation", { name: "marten threads" });
  const rows = () => threads.locator(".thread-row .sidebar-item:not(.system) .sidebar-name");
  await expect(rows()).toHaveText(["main", "third", "second", "first"]);
  await expect(threads.locator(".thread-group-name")).toHaveText(["Today"]);
  const filter = page.getByRole("button", { name: "Filter threads" });
  await expect(filter, "with no tags there is nothing to choose").toHaveCount(0);

  await threads.getByRole("button", { name: "first", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to favorites" }).click();
  await expect(rows()).toHaveText(["main", "first", "third", "second"]);

  await threads.getByRole("button", { name: "second", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Tags…" }).click();
  const tags = page.getByRole("dialog", { name: "Tags for “second”" });
  await tags.getByLabel("Add a tag").fill("Stories");
  await tags.getByLabel("Add a tag").press("Enter");
  await tags.getByRole("button", { name: "Save", exact: true }).click();
  await expect(tags).toBeHidden();
  await expect(threads.locator(".thread-row", { has: page.getByText("second", { exact: true }) }).locator(".sidebar-tags")).toContainText("Stories");
  await filter.click();
  const panel = page.getByRole("dialog", { name: "Filter threads" });
  await expect(panel.locator(".filter-label")).toHaveText(["Stories"]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  await threads.getByRole("button", { name: "main", exact: true }).click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(page.locator(".topbar-thread")).toBeEnabled();
  await filter.click();
  const stories = panel.getByRole("button", { name: /^Stories/ });
  await stories.click();
  await expect(stories).toHaveAttribute("aria-pressed", "true");
  await expect(rows()).toHaveText(["main", "first", "second"]);
  await page.keyboard.press("Escape");
  const pill = page.getByRole("button", { name: "Stop showing only Stories" });
  await expect(pill).toBeVisible();

  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(pill).toBeVisible();
  await expect(rows()).toHaveText(["main", "first", "second"]);

  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.locator(".topbar-thread")).toHaveText("first");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.locator(".topbar-thread")).toHaveText("second");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.locator(".topbar-thread"), "third isn't shown, so down from the bottom is the top").toHaveText("main");

  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto("/workspace/marten/third");
  await send(other, "written from another tab");
  await other.close();
  await expect(filter, "the filter says a thread it keeps out has a new message").toHaveAccessibleName("Filter threads");
  await expect(filter.locator(".unread-dot")).toBeVisible();
  await expect(filter).toContainText("(unread in threads the filter hides)");
  await expect(rows()).toHaveText(["main", "first", "second"]);
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(page.locator(".topbar-thread"), "Alt, Shift and Down reach it").toHaveText("third");
  await expect(rows(), "and the open thread stays in view").toHaveText(["main", "first", "third", "second"]);
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(pill).toBeHidden();
  await expect(rows()).toHaveText(["main", "first", "third", "second"]);
  await finish();
});

test("effort and model sit together in the message box, a change shows at once and holds, and settings reopens on the last page", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ibis");

  const effort = page.getByRole("button", { name: /^Reasoning effort:/ });
  await effort.click();
  const level = page.getByRole("menu", { name: "Reasoning effort" }).getByRole("menuitem").first();
  const chosen = (await level.locator(".menu-label").textContent()) ?? "";
  await level.click();
  await expect(effort).toContainText(chosen);

  await page.getByRole("button", { name: /^Chat model:/ }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker.getByRole("option", { name: "anthropic:fast-fixture" }).click();
  await expect(picker).toBeHidden();
  const model = page.getByRole("button", { name: /^Chat model:/ });
  await expect(model).toContainText("fast-fixture");
  await expect(page.getByText("ibis’s default now uses fast-fixture")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Chat model:/ })).toContainText("fast-fixture");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/#settings\/models$/);
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Usage & budgets" }).click();
  await page.getByRole("button", { name: "Back to chat" }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/#settings\/usage$/);
  await finish();
});

test("a chat log search from before the reading database shows the segment each message it found is in, and the segment can be excluded and included from there", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "recovery");
  const reply = page.locator("article.message.assistant").last();
  await expect(reply).toContainText("Found it with the chat log fixture.");
  await reply.locator(".tool-head", { hasText: "chat_logs" }).click();
  const copy = reply.locator(".message-copy");
  await expect(copy).toHaveText("main segment 0Exclude");
  await copy.getByRole("button", { name: "Exclude main segment 0 from search" }).click();
  await expect(copy).toHaveText("main segment 0, excludedInclude");
  await expect(copy).toHaveClass(/excluded/);
  await copy.getByRole("button", { name: "Include main segment 0 in search" }).click();
  await expect(copy).toHaveText("main segment 0Exclude");
  await finish();
});

test("the usage display refreshes after a reply and otherwise leaves the daemon alone", async ({ page }) => {
  const check = await watchPage(page);
  let usageRequests = 0;
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => { if (String(payload).includes('"name":"usage"')) usageRequests += 1; });
  });
  const settled = async (): Promise<number> => {
    let seen = -1;
    await expect.poll(() => {
      const unchanged = usageRequests === seen;
      seen = usageRequests;
      return unchanged;
    }, { intervals: [1000], message: "usage requests should stop on their own" }).toBe(true);
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    return usageRequests;
  };
  await page.addInitScript("localStorage.setItem('shore.view.v1.usage', 'always')");
  await signIn(page);
  await createCharacter(page, "lumen");
  const beforeReply = await settled();
  expect(beforeReply).toBeGreaterThan(0);
  await send(page, "A reply that spends something");
  await expect.poll(() => usageRequests).toBeGreaterThan(beforeReply);
  await settled();
  await check();
});

const LONG_STATUS = "reading https://example.org/the_long_article_everyone_keeps_sending_me_this_week";

test("the sidebar's status row turns typed statuses on and off, keeps them after a reload, offers the ones used before and forgets one", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "plover");

  const unset = page.getByRole("button", { name: "Set status", exact: true });
  await expect(unset).toHaveText("Set status");
  await unset.click();
  const panel = page.getByRole("dialog", { name: "Your status" });
  const field = panel.getByRole("textbox", { name: "Add a status" });
  await expect(field).toBeFocused();
  await field.fill("busy");
  await field.press("Enter");
  await field.fill("home");
  await field.press("Enter");
  const both = page.getByRole("button", { name: "Your status: busy, home", exact: true });
  await expect(both).toHaveText("busy, home");

  await page.reload();
  await expect(both).toHaveText("busy, home");
  await both.click();
  await expect(panel.locator(".status-chip-name")).toHaveText(["busy", "home"]);
  await panel.getByRole("button", { name: "Turn off busy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your status: home", exact: true })).toHaveText("home");
  const used = panel.getByRole("list", { name: "Used before" });
  await expect(used.locator(".status-pick")).toHaveText(["busy"]);
  await panel.getByRole("button", { name: "Forget busy", exact: true }).click();
  await expect(used).toHaveCount(0);
  await panel.getByRole("button", { name: "Turn all off", exact: true }).click();
  await expect(unset).toHaveText("Set status");
  await expect(used.locator(".status-pick")).toHaveText(["home"]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await finish();
});

interface Player { controls: boolean; muted: boolean; paused: boolean; currentTime: number }
interface Boxed { getBoundingClientRect: () => { left: number; right: number; width: number; height: number } }

test("a sent video plays in the browser's own player at a size its controls fit however small the clip, a click pauses it and the next reply leaves it paused where it was, and it keeps inside the column on the narrowest phone and under the height of a short window", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "gannet");
  await send(page, "send video fixture");
  const reply = page.locator("article.message.assistant", { has: page.locator("video") });
  const square = reply.locator("video").nth(0);
  const strip = reply.locator("video").nth(1);
  await expect(reply.locator("video")).toHaveCount(2);
  const playing = (player: Locator) => player.evaluate((video: Player) => video.controls && video.muted && !video.paused && video.currentTime > 0);
  const measure = () => reply.evaluate((article: { querySelector: (selector: string) => Boxed | null; querySelectorAll: (selector: string) => Iterable<Boxed> }) => {
    const edges = (part: Boxed | null) => {
      if (part === null) throw new Error("the reply has no body");
      const { left, right, width, height } = part.getBoundingClientRect();
      return { left, right, width, height };
    };
    return { column: edges(article.querySelector(".message-body")), players: [...article.querySelectorAll("video")].map(edges) };
  });
  const expectInsideColumn = async (layout: "desktop" | "mobile") => {
    await expect(page.locator(".shell")).toHaveAttribute("data-layout", layout);
    const { column: around, players } = await measure();
    expect(players).toHaveLength(2);
    for (const box of players) {
      expect(box.left).toBeGreaterThanOrEqual(around.left);
      expect(box.right).toBeLessThanOrEqual(around.right);
      expect(box.width).toBeGreaterThanOrEqual(Math.min(240, around.width));
      expect(box.height).toBeGreaterThanOrEqual(135);
    }
    return players;
  };
  for (const player of [square, strip]) {
    await expect.poll(() => playing(player)).toBe(true);
    await expect(player, "pictures zoom on a click, a video does not").toHaveCSS("cursor", "auto");
  }
  await expectInsideColumn("desktop");

  await square.click({ position: { x: 120, y: 40 } });
  await expect.poll(() => square.evaluate((video: Player) => video.paused)).toBe(true);
  const stoppedAt = await square.evaluate((video: Player) => video.currentTime);
  await send(page, "words after the video");
  expect(await square.evaluate((video: Player) => [video.paused, video.currentTime])).toEqual([true, stoppedAt]);
  await expect.poll(() => playing(strip)).toBe(true);

  await page.setViewportSize({ width: 280, height: 653 });
  await expectInsideColumn("mobile");

  await page.setViewportSize({ width: 1440, height: 300 });
  const short = await expectInsideColumn("desktop");
  expect(short[0]?.height).toBeLessThanOrEqual(210);
  await finish();
});

interface Sized { scrollWidth: number; clientWidth: number }

async function expectPanelInsideWindow(page: Page): Promise<void> {
  const panel = page.getByRole("dialog", { name: "Your status" });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null) throw new Error("the status panel is not on the page");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(await panel.evaluate((element: Sized & { querySelectorAll: (selector: string) => Iterable<Sized> }) => [element, ...element.querySelectorAll("*")].every((part) => part.scrollWidth <= part.clientWidth))).toBe(true);
}

async function expectFooterInsideSidebar(page: Page, connection: string, place?: "beside Settings" | "below Settings"): Promise<void> {
  const sidebar = page.getByRole("complementary", { name: "Characters and threads" });
  await sidebar.evaluate(async (side: { getAnimations: () => { finished: Promise<unknown> }[] }) => { await Promise.all(side.getAnimations().map((animation) => animation.finished)); });
  const edges = async (part: Locator) => {
    const box = await part.boundingBox();
    if (box === null) throw new Error("a part of the sidebar's footer is not on the page");
    return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height, middle: box.y + box.height / 2 };
  };
  const settingsButton = page.getByRole("button", { name: "Settings", exact: true });
  const around = await edges(sidebar);
  const status = await edges(page.getByRole("button", { name: /^(?:Set|Your) status/ }));
  const settings = await edges(settingsButton);
  const link = await edges(page.getByText(connection, { exact: true }));
  expect(await sidebar.evaluate((side: Sized) => side.scrollWidth - side.clientWidth)).toBe(0);
  for (const part of [status, settings, link]) {
    expect(part.left).toBeGreaterThanOrEqual(around.left);
    expect(part.right).toBeLessThanOrEqual(around.right);
    expect(part.bottom).toBeLessThanOrEqual(around.bottom);
  }
  expect(await settingsButton.locator(".sidebar-name").evaluate((name: Sized) => name.scrollWidth - name.clientWidth), `"Settings" is cut short with "${connection}"`).toBe(0);
  expect(status.bottom).toBeLessThanOrEqual(settings.top);
  expect(Math.abs(link.right - status.right), `"${connection}" keeps to the right edge`).toBeLessThanOrEqual(1);
  const below = link.top >= settings.bottom;
  if (place !== undefined) expect(below ? "below Settings" : "beside Settings", `where "${connection}" is`).toBe(place);
  if (below) {
    expect(Math.abs(settings.right - status.right), "Settings fills its own row").toBeLessThanOrEqual(1);
  } else {
    expect(settings.right).toBeLessThanOrEqual(link.left);
    expect(Math.abs(settings.middle - link.middle)).toBeLessThanOrEqual(1);
  }
}

test("the sidebar's footer keeps the user's status, Settings and the connection whole and inside the sidebar, with the longest status and the largest text, while reconnecting and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  let cut = false;
  let live: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    if (cut) { void socket.close(); return; }
    socket.connectToServer();
    live = socket;
  });
  await signIn(page);
  await createCharacter(page, "plover");
  const status = page.getByRole("button", { name: /^(?:Set|Your) status/ });
  await expect(status).toHaveText("Set status");
  await expectFooterInsideSidebar(page, "Connected", "beside Settings");

  await status.click();
  const panel = page.getByRole("dialog", { name: "Your status" });
  await panel.getByRole("textbox", { name: "Add a status" }).fill(LONG_STATUS);
  await panel.getByRole("textbox", { name: "Add a status" }).press("Enter");
  await panel.getByRole("textbox", { name: "Add a status" }).fill("home");
  await panel.getByRole("textbox", { name: "Add a status" }).press("Enter");
  await expect(status).toHaveText(`${LONG_STATUS}, home`);
  await expect(status).toHaveAttribute("title", `Your status: ${LONG_STATUS}, home`);
  await expectPanelInsideWindow(page);
  await panel.getByRole("button", { name: `Turn off ${LONG_STATUS}`, exact: true }).click();
  await expect(panel.locator(".status-pick")).toHaveText([LONG_STATUS]);
  await expectPanelInsideWindow(page);
  await panel.locator(".status-pick").click();
  await panel.getByRole("button", { name: "Turn off home", exact: true }).click();
  await expect(panel.locator(".status-pick")).toHaveText(["home"]);
  await expect(status).toHaveText(LONG_STATUS);
  await expectPanelInsideWindow(page);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expectFooterInsideSidebar(page, "Connected", "beside Settings");

  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(status).toHaveText(LONG_STATUS);
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expectFooterInsideSidebar(page, "Connected");
  await status.click();
  await expectPanelInsideWindow(page);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
  await expectFooterInsideSidebar(page, "Connected");

  cut = true;
  await live?.close();
  await expect(page.getByText("Reconnecting…", { exact: true })).toBeVisible();
  await expectFooterInsideSidebar(page, "Reconnecting…");
  await status.click();
  await expectPanelInsideWindow(page);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "desktop");
  await expectFooterInsideSidebar(page, "Reconnecting…");
  await finish();
});

async function expectOfferInsideNote(note: Locator): Promise<void> {
  const edges = async (part: Locator) => {
    const box = await part.boundingBox();
    if (box === null) throw new Error("a part of the note is not on the page");
    return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
  };
  const [around, words, offer] = await Promise.all([edges(note), edges(note.locator(".prose")), edges(note.getByRole("button", { name: "Continue the reply" }))]);
  expect(await note.evaluate((part: Sized) => part.scrollWidth - part.clientWidth)).toBe(0);
  expect(offer.left).toBeGreaterThanOrEqual(around.left);
  expect(offer.right).toBeLessThanOrEqual(around.right);
  expect(offer.bottom).toBeLessThanOrEqual(around.bottom);
  expect(offer.top - words.bottom).toBeGreaterThanOrEqual(6);
}

test("a reply cut short by a restart says so in its thread and carries on at a click, with the offer inside its note at the largest text and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "stray");
  const note = page.locator("div.system-note").filter({ hasText: INTERRUPTED_REPLY_NOTE });
  const offer = note.getByRole("button", { name: "Continue the reply" });
  await expect(offer).toBeEnabled();
  await expectOfferInsideNote(note);

  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(offer).toBeEnabled();
  await expectOfferInsideNote(note);
  await page.setViewportSize({ width: 280, height: 653 });
  await expect(page.getByRole("complementary", { name: "Characters and threads" })).toBeHidden();
  await expectOfferInsideNote(note);

  await offer.click();
  await expect(page.locator("article.message.assistant:not(.streaming)")).toContainText("Answer");
  await expect(page.locator("article.message.assistant")).toHaveCount(1);
  await expect(note).toBeVisible();
  await expect(offer).toHaveCount(0);
  await finish();
});

test("a reply stays one row from its first frame to its saved message when the end of its stream comes late", async ({ page }) => {
  const finish = await watchPage(page);
  let holding = false;
  let late: (string | Buffer)[] | undefined;
  let browser: WebSocketRoute | undefined;
  let saved = 0;
  await page.routeWebSocket(/\/api\/swp$/, (socket) => {
    browser = socket;
    const server = socket.connectToServer();
    server.onMessage((frame) => {
      const message = JSON.parse(frame.toString()) as { type?: unknown; role?: unknown; is_final?: unknown };
      if (holding && late === undefined && message.type === "stream_end" && message.is_final === true) late = [];
      if (late !== undefined) { late.push(frame); return; }
      socket.send(frame);
      if (message.type === "new_message" && message.role === "assistant") saved += 1;
    });
  });
  await signIn(page);
  await createCharacter(page, "stray");
  const rows = page.locator("article.message.assistant");
  const settled = page.locator("article.message.assistant:not(.streaming)");
  const answer = async (start: () => Promise<void>, text: string, count: number) => {
    holding = true;
    const before = saved;
    await start();
    await expect.poll(() => saved).toBe(before + 1);
    await expect.poll(() => late?.length ?? 0).toBeGreaterThan(0);
    await expect(settled).toHaveCount(count);
    await expect(settled.last()).toContainText(text);
    await expect(rows).toHaveCount(count);
    await expect(page.getByText(text, { exact: true })).toHaveCount(1);
    holding = false;
    for (const frame of late?.splice(0) ?? []) browser?.send(frame);
    late = undefined;
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(rows).toHaveCount(count);
    await expect(page.getByText(text, { exact: true })).toHaveCount(1);
  };

  await answer(() => page.getByRole("button", { name: "Continue the reply" }).click(), "Answer 1: ", 1);
  const box = page.getByLabel("Message", { exact: true });
  await answer(async () => { await box.fill("A plain question"); await box.press("Enter"); }, "Answer 2: A plain question", 2);
  await answer(async () => { await box.fill("Run the tool loop fixture"); await box.press("Enter"); }, "Found both notes.", 3);
  await finish();
});
