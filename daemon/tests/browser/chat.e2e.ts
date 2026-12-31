import { createHash, randomBytes } from "node:crypto";
import type { Locator, Page, WebSocketRoute } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { connected, createCharacter, createProject, createThread, send, signIn, threadIn, watchPage } from "./helpers.ts";
import { INTERRUPTED_REPLY_NOTE } from "../../src/engine/interrupted_note.ts";
import { transparentPng, withTextChunk } from "../support/test_images.ts";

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

test("a streaming reply's header is as tall as a finished one's, with its label as plain text beside the name", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "lumen");
  await send(page, "Answer once, then hold regenerations");
  const settled = page.locator("article.message.assistant:not(.streaming)");
  const streaming = page.locator("article.message.assistant.streaming");
  const label = streaming.getByText("responding…", { exact: true });
  const headerHeight = async (reply: Locator) => (await reply.locator(".message-meta").boundingBox())?.height;
  for (const [layout, size] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(size);
    await expect(page.locator(".shell")).toHaveAttribute("data-layout", layout);
    const finished = await headerHeight(settled);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await settled.hover();
    await settled.getByRole("button", { name: "Regenerate", exact: true }).click();
    await page.setViewportSize(size);
    await expect(page.locator(".shell")).toHaveAttribute("data-layout", layout);
    await expect(label).toBeVisible();
    await expect(streaming, "the reply itself has taken the place of the one shown while waiting for it").toContainText("Considering the question");
    expect(await headerHeight(streaming)).toBe(finished);
    await expect(label).toHaveCSS("border-top-width", "0px");
    await expect(label).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const name = await streaming.locator(".message-name").boundingBox();
    const beside = await label.boundingBox();
    expect(beside?.x).toBeCloseTo((name?.x ?? 0) + (name?.width ?? 0) + 8, 0);
    expect(beside?.width).toBeLessThan(100);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(streaming).toHaveCount(0);
  }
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
  const generate = page.getByRole("button", { name: "Generate reply", exact: true });
  await generate.click();
  await expect(replies.last()).toContainText("Edited after stopping");
  await expect(replies).toHaveCount(2);
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(generate).toHaveCount(0);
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
  await expect(page.getByText("Your previous message to wren was not saved and has been restored to the draft.")).toBeVisible();
  await expect(page.locator("article.message.user")).toHaveCount(1);
  expect(await unconfirmedSends(page)).toBe(0);

  await box.press("Enter");
  await expect(page.locator("article.message.user").last()).toContainText("A message the daemon never received");
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(page.locator(".attachment")).toHaveCount(0);
  await check();
});

test("a picture of 15 MiB is sent, and the model and the page are both given a smaller copy, after a reload too", async ({ page }) => {
  const check = await watchPage(page);
  let largestFrame = 0;
  page.on("websocket", (socket) => { socket.on("framereceived", ({ payload }) => { largestFrame = Math.max(largestFrame, payload.length); }); });
  await signIn(page);
  await createCharacter(page, "wren");
  await page.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: withTextChunk(transparentPng(60, 40), 15 * 1024 * 1024) });
  await expect(page.getByRole("button", { name: "Remove photo.png" })).toBeVisible();
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("Please name the pictures sent");
  await box.press("Enter");
  const shown = page.locator("article.message.user img");
  await expect(page.locator("article.message.assistant").last()).toContainText("Asked to name the pictures sent: image/png under 1 KiB");
  await expect(shown).toHaveJSProperty("naturalWidth", 60);
  await connected(page);
  await page.reload();
  await expect(shown).toHaveJSProperty("naturalWidth", 60);
  expect(largestFrame).toBeLessThan(1024 * 1024);
  await check();
});

test("a file of 48 MiB uploads apart from its message, which shows how far it has got, gives everything back when stopped or reloaded, and arrives whole", async ({ page }) => {
  const check = await watchPage(page);
  let largestFrame = 0;
  page.on("websocket", (socket) => { socket.on("framesent", ({ payload }) => { largestFrame = Math.max(largestFrame, payload.length); }); });
  await signIn(page);
  await createCharacter(page, "wren");
  await createThread(page, "wren", "side");
  const network = await page.context().newCDPSession(page);
  await network.send("Network.enable");
  const uploadAt = async (bytesPerSecond: number) => { await network.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: bytesPerSecond }); };
  const film = randomBytes(48 * 1024 * 1024);
  const box = page.getByLabel("Message", { exact: true });
  const attached = page.locator(".composer .attachment");
  const uploading = page.locator("article.message.user", { hasText: "uploading…" });
  const threads = page.getByRole("navigation", { name: "wren threads" });

  await uploadAt(2 * 1024 * 1024);
  await page.locator('input[type="file"]').setInputFiles([{ name: "film.mkv", mimeType: "video/x-matroska", buffer: film }, { name: "pixel.png", mimeType: "image/png", buffer: PIXEL }]);
  await box.fill("Here is the film");
  await box.press("Enter");
  await expect(uploading).toContainText(/uploading… [1-9]\d?%/);
  await expect(uploading).toContainText("Here is the film");
  await expect(uploading.getByText("film.mkv")).toBeVisible();
  await expect(uploading.getByRole("img", { name: "pixel.png" })).toHaveJSProperty("naturalWidth", 1);
  await expect(uploading).toBeInViewport({ ratio: 1 });
  await expect(attached).toHaveCount(0);
  await threadIn(threads, "main").click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(uploading).toHaveCount(0);
  await threadIn(threads, "side").click();
  await expect(uploading).toContainText("Here is the film");

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(uploading).toHaveCount(0);
  await expect(box).toHaveValue("Here is the film");
  await expect(attached).toHaveCount(2);

  await box.press("Enter");
  await expect(uploading, "it has been put aside to send, not only shown").toContainText(/uploading… [1-9]\d?%/);
  await page.reload();
  await expect(page.getByText("Your previous message to wren was not saved and has been restored to the draft.")).toBeVisible();
  await expect(box).toHaveValue("Here is the film");
  await expect(attached).toHaveCount(2);

  await uploadAt(-1);
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText(`${createHash("sha256").update(film).digest("hex")}.mkv`);
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(page.locator("article.message.user").last().locator(".attached-file")).toHaveText("film.mkv");
  await expect(attached).toHaveCount(0);
  expect(largestFrame, "nothing big goes over the socket").toBeLessThan(64 * 1024);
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
  await threadIn(threads, "main").click();
  await expect(page.locator(".topbar-thread")).toHaveText("main");
  await expect(page.getByRole("alert").filter({ hasText: "Fixture reply failure" })).toBeVisible();
  await expect.poll(() => unconfirmedSends(page)).toBe(0);

  await threadIn(threads, "side").click();
  await expect(page.locator(".topbar-thread")).toHaveText("side");
  await expect(page.locator("article.message.user")).toHaveCount(2);
  await expect(page.locator("article.message.user").last()).toContainText("Please fail this reply once it is saved");
  await expect(box).toHaveValue("");
  await expect(page.getByText(/Draft restored|restored to the draft/)).toHaveCount(0);
  await check();
});

test("archiving the open thread takes every tab on it to the latest of the others, closes what was open there and shows the next message", async ({ page, context }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await send(page, "A message for main");
  await createThread(page, "wren", "side");
  await send(page, "A message for the side thread");

  const otherTab = await context.newPage();
  await otherTab.goto("/workspace/wren/side");
  await expect(otherTab.locator("article.message.user").last()).toContainText("A message for the side thread");
  await otherTab.getByRole("button", { name: "Thread options" }).click();
  await otherTab.getByRole("menuitem", { name: "Compact…" }).click();
  await expect(otherTab.getByRole("dialog", { name: "Compact thread" })).toBeVisible();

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
    await expect(threadIn(tab.getByRole("navigation", { name: "wren threads" }), "side")).toHaveCount(0);
    await expect(tab.locator("dialog[open]")).toHaveCount(0);
    await expect(tab.locator("article.message.user")).toContainText("A message for main");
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
  await expect(page.getByText("Stop response, or select a message (Esc does so from normal mode)", { exact: true })).toBeVisible();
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

  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page.locator(".empty-title")).toHaveText("New thread with vesper");
  await expect(box).toBeFocused();
  await page.keyboard.type("side");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".topbar-thread")).toHaveText("side");
  await expect(page.locator("article.message.assistant").last()).toContainText("side");
  await expect(box).toBeFocused();
  await check();
});

test("a full thread says so, doesn't send the next message and leaves it in the box, and takes it once compacted", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await page.locator(".model-chip").click();
  await page.getByRole("dialog", { name: "Model for new thread" }).getByRole("option", { name: /^anthropic:fast-fixture/ }).click();
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(`Fill it up\n${"the lamp ".repeat(4500)}`);
  await box.press("Enter");
  await expect(page.locator("article.message.assistant")).toHaveCount(1);
  const notice = page.locator(".banner", { hasText: "Context is full." });
  await expect(notice).toContainText("Compact this thread before sending another message.");
  await expect(page.getByRole("button", { name: "Context 100%", exact: true })).toBeVisible();

  await box.fill("Is there room?");
  await box.press("Enter");
  await expect(page.getByText("This thread is full; message not sent.").first()).toBeVisible();
  await expect(box).toHaveValue("Is there room?");
  await expect(page.locator("article.message.user")).toHaveCount(1);

  await notice.getByRole("button", { name: "Compact…" }).click();
  const dialog = page.getByRole("dialog", { name: "Compact thread" });
  await dialog.getByLabel("Turns to keep").fill("0");
  await dialog.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(page.locator(".handover-card-body")).toHaveText("They lit the lamp.");
  await expect(notice).toBeHidden();
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText("Is there room?");
  await expect(box).toHaveValue("");
  await check();
});

test("compacting from the palette starts on Enter, archives all but the turns asked to be kept, and leaves a handover that can be edited and is what the character goes on from", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  await send(page, "Compact this turn");
  await send(page, "Keep the recent turn");

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByLabel("Search commands").fill("Compact thread");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Compact thread" });
  await expect(dialog.getByRole("button", { name: "Compact", exact: true })).toBeFocused();
  await dialog.getByLabel("Focus").fill("the oil");
  await dialog.getByLabel("Turns to keep").fill("1");
  await dialog.getByLabel("Turns to keep").press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.locator("article.message.user")).toHaveCount(1);
  await expect(page.locator("article.message.user")).toContainText("Keep the recent turn");

  const card = page.locator(".handover-card");
  await expect(card.locator(".handover-card-body")).toHaveText("They lit the lamp. Above all: the oil");
  await expect(card.locator(".handover-card-body"), "the card starts folded").toBeHidden();
  await card.locator("summary").click();
  await expect(card.locator(".handover-card-body")).toBeVisible();
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const editing = page.getByRole("dialog", { name: "Edit handover" });
  await expect(editing.getByLabel("Handover")).toBeFocused();
  await editing.getByLabel("Handover").fill("They put the lamp out.");
  await editing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editing).toBeHidden();
  await expect(card.locator(".handover-card-body"), "pressing Edit doesn't fold the card").toBeVisible();
  await expect(card.locator(".handover-card-body")).toHaveText("They put the lamp out.");
  await page.reload();
  await expect(card.locator(".handover-card-body")).toHaveText("They put the lamp out.");

  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Compact…" }).click();
  await dialog.getByLabel("Turns to keep").fill("0");
  await dialog.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(page.locator("article.message.user")).toHaveCount(0);
  await expect(card.locator(".handover-card-body")).toHaveText("They lit the lamp.");
  await page.getByLabel("Message", { exact: true }).fill("What now?");
  await page.keyboard.press("Enter");
  await expect(page.locator("article.message.assistant").last(), "the next reply is asked for with the handover first").toContainText(/Handover summary:\]\s*They lit the lamp\.\s*\[End of handover\./);
  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect(card).toHaveCount(2);
  await expect(card.first()).toContainText("Handover at the start of this segment");
  await expect(card.last()).toContainText("Handover generated when this segment was compacted");
  await page.getByRole("button", { name: "Back to current", exact: true }).first().click();
  await expect(card).toHaveCount(1);

  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Compact…" }).click();
  await dialog.getByLabel("Generate handover").uncheck();
  await expect(dialog.getByLabel("Focus")).toHaveCount(0);
  await dialog.getByLabel("Turns to keep").fill("0");
  await dialog.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("article.message")).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add handover", exact: true })).toBeVisible();
  await page.getByLabel("Message", { exact: true }).fill("And now?");
  await page.keyboard.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText("And now?");
  await expect(page.locator("article.message.assistant").last(), "the next reply is asked for with no handover").not.toContainText("lit the lamp");
  await check();
});

test("a thread's menu in the sidebar edits, pins and archives it without opening it, archiving the open thread lands on the latest of the others, and a thread's archive warning says so only when it is the open one", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "plover");
  await createThread(page, "plover", "side");
  await send(page, "written in side");
  const threads = page.getByRole("navigation", { name: "plover threads" });

  await threadIn(threads, "main").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Options for main" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit thread…", "Fork…", "Pin", "Move to project…", "Hide from sidebar", "Archive…"]);
  await expect(menu.getByRole("menuitem", { name: "Archive…" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await threadIn(threads, "main").hover();
  await threads.getByRole("button", { name: "Options for main" }).click();
  await page.getByRole("menuitem", { name: "Edit thread…" }).click();
  const edit = page.getByRole("dialog", { name: "Edit thread" });
  const byModel = edit.getByRole("button", { name: "Auto-generate title" });
  await expect(edit.getByLabel("Name", { exact: true })).toBeFocused();
  await byModel.click();
  await expect(edit.getByRole("alert")).toHaveText("Thread has no messages to generate a title from.");
  await edit.getByLabel("Name", { exact: true }).fill("Everyday");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(threadIn(threads, "Everyday")).toBeVisible();
  await expect(page.locator(".topbar-thread")).toHaveText("side");

  await threadIn(threads, "Everyday").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin" }).click();
  await expect(threads.locator(".thread-group-name")).toHaveText(["Pinned", "Recent"]);
  await expect(threads.locator(".thread-row .sidebar-name")).toHaveText(["Everyday", "side"]);
  await expect(page.locator(".topbar-thread")).toHaveText("side");

  await threadIn(threads, "side").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive" }).click();
  const archive = page.getByRole("dialog", { name: "Archive “side”?" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(archive).toBeHidden();
  await expect(page.locator(".topbar-thread")).toHaveText("Everyday");
  await expect(page).toHaveURL(/\/workspace\/plover\/main$/);
  await expect(threadIn(threads, "side")).toHaveCount(0);
  await send(page, "after the archive");
  await expect(page.locator("article.message.user").last()).toContainText("after the archive");

  await createThread(page, "plover", "later");
  await threadIn(threads, "Everyday").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive" }).click();
  const everyday = page.getByRole("dialog", { name: "Archive “Everyday”?" });
  await expect(everyday).toContainText("This thread will move to Archived. Its messages remain searchable.");
  await everyday.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(everyday).toBeHidden();
  await expect(threads.locator(".thread-row .sidebar-name")).toHaveText(["later"]);
  await expect(page.locator(".topbar-thread")).toHaveText("later");

  await threadIn(threads, "later").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit thread…" }).click();
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue("later");
  await expect(edit.getByLabel("Name", { exact: true })).toBeFocused();
  await byModel.click();
  await expect(edit).toBeHidden();
  await expect(page.locator(".topbar-thread")).toHaveText(/^Now Answer \d+: later$/);
  await finish();
});

test("Alt and the arrows follow the sidebar as it is shown, pinned threads first and then the latest, or by project, where a new message in a project's thread lights its row, or its project's row when that is folded", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "marten");
  for (const name of ["first", "second", "third"]) await createThread(page, "marten", name);
  const threads = page.getByRole("navigation", { name: "marten threads" });
  const headings = threads.locator(".thread-group-name");
  const rows = () => threads.locator(".thread-row .sidebar-name");
  await expect(rows()).toHaveText(["third", "second", "first", "main"]);
  await expect(headings).toHaveText(["Recent"]);

  await threadIn(threads, "first").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin" }).click();
  await expect(rows()).toHaveText(["first", "third", "second", "main"]);
  await expect(headings).toHaveText(["Pinned", "Recent"]);

  await createProject(page, "Stories");
  for (const name of ["first", "second"]) {
    await threadIn(threads, name).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to project…" }).click();
    const move = page.getByRole("dialog", { name: `Move “${name}”` });
    await move.getByLabel("Project").selectOption({ label: "Stories" });
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await expect(move).toBeHidden();
  }
  await expect(rows(), "moving them leaves them where they were").toHaveText(["first", "third", "second", "main"]);

  const open = page.locator(".topbar-thread");
  await threadIn(threads, "main").click();
  await expect(open).toHaveText("main");
  await expect(open).toBeEnabled();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(open, "down from the bottom is the top").toHaveText("first");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(open).toHaveText("third");

  await page.getByRole("button", { name: "Sidebar view", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Group by project", exact: true }).click();
  await expect(headings).toHaveText(["Projects"]);
  await expect(rows()).toHaveText(["third", "main", "second", "first"]);
  await page.reload();
  await connected(page);
  await expect(rows()).toHaveText(["third", "main", "second", "first"]);
  await expect(open).toHaveText("third");
  await expect(open).toBeEnabled();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(open).toHaveText("main");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(open, "on into the next project").toHaveText("second");
  await threadIn(threads, "main").click();
  await expect(open).toHaveText("main");

  const stories = threads.locator(".project-item", { hasText: "Stories" });
  const second = threads.getByRole("group", { name: "Stories threads" }).locator(".thread-row", { hasText: "second" });
  await expect(second.locator(".unread-dot")).toHaveCount(0);
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto("/workspace/marten/second");
  await send(other, "written from another tab");
  await other.close();
  await expect(second.locator(".unread-dot"), "the thread's own row says it has a new message").toBeVisible();
  await expect(stories.locator(".unread-dot")).toHaveCount(0);
  await expect(rows(), "and its project comes first").toHaveText(["second", "first", "third", "main"]);
  await threads.getByRole("button", { name: "Collapse Stories threads" }).click();
  await expect(rows()).toHaveText(["third", "main"]);
  await expect(stories.locator(".unread-dot"), "the folded project's row says one of its threads has a new message").toBeVisible();
  await expect(stories).toContainText("(1 unread message)");
  await stories.click();
  await expect(page.getByRole("heading", { name: "Stories", level: 1 })).toBeVisible();
  await expect(page.getByRole("list", { name: "Threads" }).getByRole("button", { name: /^second/ })).toContainText("(1 unread message)");
  await finish();
});

test("choosing a model that can't read the thread's earlier thinking says so before it is saved, on a desktop and on a phone", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "heron");
  await send(page, "signed thinking fixture");

  const picker = page.getByRole("dialog", { name: "Choose a model" });
  const warning = picker.getByText("This model can’t read earlier thinking in this thread.");
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.getByRole("button", { name: /^Chat model:/ }).click();
    await expect(picker.getByRole("option", { name: "anthropic:fast-fixture" })).toBeVisible();
    await expect(warning).toBeHidden();
    await picker.getByRole("option", { name: "anthropic:fast-fixture" }).click();
    await expect(warning).toBeInViewport();
    await expect(picker.getByRole("button", { name: "Save", exact: true })).toBeInViewport();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  }
  await finish();
});

test("a model and its effort are chosen together, for the thread or as the default, and hold, and settings reopens on the last page", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ibis");

  const model = page.getByRole("button", { name: /^Chat model:/ });
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await model.click();
  await picker.getByRole("radio", { name: "ibis’s default" }).click();
  await picker.getByRole("radio", { name: "max", exact: true }).click();
  await picker.getByRole("button", { name: "Save", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(model).toHaveText("claude-opus-4-8max");
  await expect(page.getByText("ibis’s default now uses claude-opus-4-8 · max")).toBeVisible();
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(model, "a new thread starts with both").toHaveText("claude-opus-4-8max");
  await page.goBack();

  await model.click();
  await picker.getByRole("option", { name: "anthropic:fast-fixture" }).click();
  await picker.getByRole("button", { name: "Save", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(model).toContainText("fast-fixture");
  await expect(page.getByText("This thread now uses fast-fixture")).toBeVisible();

  await page.reload();
  await connected(page);
  await expect(page.getByRole("button", { name: /^Chat model:/ })).toContainText("fast-fixture");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/#settings\/models$/);
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Usage & limits" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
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
    await connected(page);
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

interface Player { controls: boolean; muted: boolean; paused: boolean; currentTime: number; duration: number }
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

test("sent audio waits under its name to be started, plays on when the next reply comes, and keeps inside the column on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "plover");
  await send(page, "send audio fixture");
  const reply = page.locator("article.message.assistant", { has: page.locator("audio") });
  const player = reply.locator("audio");
  await expect(player).toHaveCount(1);
  await expect(reply.locator(".sent-audio .picture-name")).toHaveText("a rather long name for a song of thirty quiet seconds");
  await expect(reply.locator(".picture-name", { hasText: "broken.ogg" })).toHaveAttribute("title", /failed to transcode to MP3/);
  const state = () => player.evaluate((audio: Player) => [audio.paused, audio.currentTime > 0]);
  await expect.poll(() => player.evaluate((audio: Player) => Math.round(audio.duration))).toBe(30);
  expect(await state()).toEqual([true, false]);

  await player.click({ position: { x: 24, y: 27 } });
  await expect.poll(state).toEqual([false, true]);
  await send(page, "words over the song");
  expect(await state()).toEqual([false, true]);

  await page.setViewportSize({ width: 280, height: 653 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "mobile");
  const [column, name, box] = [await reply.locator(".message-body").boundingBox(), await reply.locator(".sent-audio .picture-name").boundingBox(), await player.boundingBox()];
  if (column === null || name === null || box === null) throw new Error("the reply, the name or the player is not on the page");
  for (const part of [name, box]) {
    expect(part.x).toBeGreaterThanOrEqual(column.x);
    expect(part.x + part.width).toBeLessThanOrEqual(column.x + column.width);
  }
  await finish();
});

interface Sized { scrollWidth: number; clientWidth: number }

async function expectFooterInsideSidebar(page: Page): Promise<void> {
  const sidebar = page.getByRole("complementary", { name: "Characters and threads" });
  await sidebar.evaluate(async (side: { getAnimations: () => { finished: Promise<unknown> }[] }) => { await Promise.all(side.getAnimations().map((animation) => animation.finished)); });
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const [around, button] = [await sidebar.boundingBox(), await settings.boundingBox()];
  if (around === null || button === null) throw new Error("the sidebar or its Settings button is not on the page");
  expect(await sidebar.evaluate((side: Sized) => side.scrollWidth - side.clientWidth)).toBe(0);
  expect(button.x).toBeGreaterThanOrEqual(around.x);
  expect(button.x + button.width).toBeLessThanOrEqual(around.x + around.width);
  expect(button.y + button.height).toBeLessThanOrEqual(around.y + around.height);
  expect(await settings.locator(".sidebar-name").evaluate((name: Sized) => name.scrollWidth - name.clientWidth), "Settings is cut short").toBe(0);
}

test("the sidebar's footer keeps Settings whole and inside the sidebar, with the largest text and on the narrowest phone, and only a banner says the connection is lost, on every page", async ({ page }) => {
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
  await expectFooterInsideSidebar(page);

  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await connected(page);
  await expectFooterInsideSidebar(page);

  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
  await expectFooterInsideSidebar(page);

  cut = true;
  await live?.close();
  await expect(page.locator(".banner")).toContainText("Reconnecting…");
  await expectFooterInsideSidebar(page);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "desktop");
  for (const place of ["settings/usage", "activity", "projects", ""]) {
    await page.evaluate(`location.hash = "${place}"`);
    await expect(page.locator(".banner").filter({ hasText: /Reconnecting…|Can’t reach Shore/ }), `on #${place}`).toBeVisible();
  }
  await finish();
});

async function expectOfferInsideNote(note: Locator): Promise<void> {
  const edges = async (part: Locator) => {
    const box = await part.boundingBox();
    if (box === null) throw new Error("a part of the note is not on the page");
    return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
  };
  const [around, words, offer] = await Promise.all([edges(note), edges(note.locator(".prose")), edges(note.getByRole("button", { name: "Continue response" }))]);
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
  const offer = note.getByRole("button", { name: "Continue response" });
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

  await answer(() => page.getByRole("button", { name: "Continue response" }).click(), "Answer 1: ", 1);
  const box = page.getByLabel("Message", { exact: true });
  await answer(async () => { await box.fill("A plain question"); await box.press("Enter"); }, "Answer 2: A plain question", 2);
  await answer(async () => { await box.fill("Run the tool loop fixture"); await box.press("Enter"); }, "Found both notes.", 3);
  await finish();
});

test("a long line in a code block wraps beside its number, and selecting the code leaves the numbers out", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "lumen");
  const code = `first\n\n  ${"word ".repeat(80)}end\n${"x".repeat(400)}\nlast`;
  await send(page, `Some code:\n\n\`\`\`js\n${code}\n\`\`\``);
  const block = page.locator("article.message.assistant:not(.streaming) .code-block pre");
  const lines = block.locator(".code-line");
  await expect(lines).toHaveCount(5);
  for (const size of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    const [one = 0, blank, words, unbroken, last] = await Promise.all((await lines.all()).map(async (line) => (await line.boundingBox())?.height));
    expect([blank, last]).toEqual([one, one]);
    expect(Math.min(words ?? 0, unbroken ?? 0)).toBeGreaterThan(one * 1.5);
    expect(await block.evaluate((pre: Sized) => pre.scrollWidth - pre.clientWidth)).toBe(0);
  }
  expect(await page.evaluate("getComputedStyle(document.querySelector('.assistant .code-line'), '::before').content")).toContain("counter(code-line)");
  expect(await page.evaluate("getSelection().selectAllChildren(document.querySelector('.assistant .code-block pre')); getSelection().toString()")).toBe(code);
  await check();
});

test("the end of a thread stays in view as the message box grows and the window shrinks, and a click outside keeps what was typed in a dialog", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "heron");
  for (let count = 1; count <= 5; count += 1) await send(page, `Line ${String(count)}\n\nof a talk\n\nlong enough\n\nto scroll`);
  const log = page.getByRole("log");
  const below = () => log.evaluate((node: { scrollHeight: number; scrollTop: number; clientHeight: number }) => Math.round(node.scrollHeight - node.scrollTop - node.clientHeight));
  await expect.poll(below).toBe(0);
  await page.getByLabel("Message", { exact: true }).fill("one\ntwo\nthree\nfour\nfive\nsix");
  await expect.poll(below).toBe(0);
  await page.setViewportSize({ width: 390, height: 460 });
  await expect.poll(below).toBe(0);
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: /^Edit thread/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill("A talk half named");
  await page.mouse.click(20, 680);
  await expect(dialog.getByRole("textbox").first()).toHaveValue("A talk half named");
  await finish();
});

test("going quickly through the threads by keyboard keeps the connection, and Shore opens again on the last one", async ({ page }) => {
  await signIn(page);
  await createCharacter(page, "plover");
  for (const name of ["Reeds", "Shingle", "Marram"]) await createThread(page, "plover", name);
  let closed = 0;
  page.on("websocket", () => { closed += 1; });
  await page.keyboard.down("Alt");
  for (let step = 0; step < 90; step += 1) {
    await page.keyboard.press(step % 6 < 3 ? "ArrowDown" : "ArrowUp");
    await page.waitForTimeout(15);
  }
  await page.keyboard.up("Alt");
  await page.locator(".sidebar-list .sidebar-item", { hasText: "Shingle" }).click();
  await expect(page.locator("article.message.user")).toContainText("Shingle");
  expect(closed, "no new connection was needed").toBe(0);
  await page.goto("/");
  await expect(page.locator(".topbar-thread")).toHaveText("Shingle");
});

test("a command is shown while it is being written, following its newest line, and what was written stays when the reply is cut off", async ({ page, context }) => {
  const check = await watchPage(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  await createCharacter(page, "lumen");
  const box = page.getByLabel("Message", { exact: true });
  await box.fill("Run the cut off command fixture");
  await box.press("Enter");
  const atEnd = (selector: string) => page.evaluate(`(() => { const pre = document.querySelector(${JSON.stringify(selector)}); return pre !== null && pre.scrollTop > 0 && pre.scrollHeight - pre.scrollTop - pre.clientHeight < 2; })()`);
  const writing = page.locator("article.message.assistant.streaming .tool.open");
  await expect(writing.getByText("Writing…", { exact: true })).toBeVisible();
  await expect(writing.locator("pre")).toContainText('print("step 20")');
  await expect.poll(() => atEnd("article.message.assistant.streaming .tool.open pre")).toBe(true);

  const reply = page.locator("article.message.assistant:not(.streaming)");
  const cut = reply.locator(".tool.cut-off");
  await expect(cut).toContainText("Cut off before it ran");
  await expect(cut.locator("pre")).toContainText('print("step 40');
  expect(await atEnd(".tool.cut-off pre"), "opens where the command stopped").toBe(true);
  await expect(reply.locator(".reply-failed")).toContainText("Fixture refusal");
  await cut.getByRole("button", { name: "Copy code", exact: true }).click();
  expect(await page.evaluate("navigator.clipboard.readText()")).toMatch(/^cat > build\.py <<'EOF'\nprint\("step 1"\)\n[^]*print\("step 40\\?"?\)?$/);
  await page.reload();
  await connected(page);
  await expect(cut).toContainText("Cut off before it ran");
  await check();
});
