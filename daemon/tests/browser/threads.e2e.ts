import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createThread, send, signIn, watchPage } from "./helpers.ts";

interface Spacing { lineHeight: string; paddingTop: string; paddingBottom: string; borderTopWidth: string; borderBottomWidth: string }
interface Coloured { ownerDocument: { defaultView: { getComputedStyle: (node: Coloured) => { color: string } } | null } }
interface TextBox { rows: number; offsetHeight: number; ownerDocument: { defaultView: { getComputedStyle: (box: TextBox) => Spacing } | null } }

async function expectTextBoxesAsTallAsTheirRows(page: Page, where: string): Promise<void> {
  const boxes = await textBoxLines(page);
  expect(boxes.map((box) => box.rows), `${where} has a purpose and a prompt files box`).toEqual([2, 3]);
  expect(boxes.map((box) => box.lines), where).toEqual([2, 3]);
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

async function expectRowLaidOut(row: Locator, where: string): Promise<void> {
  const item = row.locator(".sidebar-item");
  expect(await item.evaluate(spill), `${where}: nothing spills out of the row`).toBe(0);
  const around = await edgesOf(item);
  const selectors = [".sidebar-icon", ".sidebar-name", ".sidebar-locked", ".sidebar-draft", ".sidebar-time"];
  const parts = await Promise.all(selectors.map((selector) => edgesOf(item.locator(selector))));
  for (const selector of selectors.filter((one) => one !== ".sidebar-name")) expect(await item.locator(selector).evaluate(spill), `${where}: ${selector} is not squeezed`).toBe(0);
  for (const [index, part] of parts.entries()) {
    expect(part.left, `${where}: part ${String(index)} starts inside the row`).toBeGreaterThanOrEqual(around.left);
    expect(part.right, `${where}: part ${String(index)} ends inside the row`).toBeLessThanOrEqual(around.right);
    expect(Math.abs((part.top + part.bottom) / 2 - (around.top + around.bottom) / 2), `${where}: part ${String(index)} sits on the row's midline`).toBeLessThanOrEqual(1.5);
    const next = parts[index + 1];
    if (next !== undefined) expect(part.right, `${where}: part ${String(index)} ends before the next starts`).toBeLessThanOrEqual(next.left);
  }
  await row.hover();
  await expect(row.locator(".sidebar-time")).toBeHidden();
  const [draft, more] = await Promise.all([edgesOf(item.locator(".sidebar-draft")), edgesOf(row.locator(".thread-more"))]);
  expect(draft.right, `${where}: the options button leaves the row's marks showing`).toBeLessThanOrEqual(more.left);
  expect(more.right, `${where}: the options button stays inside the row`).toBeLessThanOrEqual(around.right);
}

test("a row's icon, name, lock, unsent message and time sit on one line inside it, the icon orange while there are unread messages, and on hover the options button takes the time's place, at the largest text and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  const long = "a-thread-whose-name-runs-on-well-past-the-sidebar";
  await signIn(page);
  await createCharacter(page, "kestrel");
  await createThread(page, "kestrel", long);
  await page.getByRole("button", { name: `Options for ${long}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Thread settings…" }).click();
  const settings = page.getByRole("dialog", { name: /Thread settings/ });
  await settings.getByLabel("Lock the label, purpose and prompt files").check();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings).toBeHidden();
  await page.getByLabel("Message", { exact: true }).fill("words not sent yet");
  await createThread(page, "kestrel", "quiet");
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto(`/workspace/kestrel/${long}`);
  await send(other, "written from another tab");
  await other.close();
  const row = page.locator(".sidebar-threads .thread-row", { has: page.getByText(long, { exact: true }) });
  await expect(row.locator(".sidebar-item > .sr-only")).toHaveText("(1 unread message)");
  await expect(row.locator(".sidebar-time")).toHaveText("now");
  const accent = await page.evaluate<string>("(() => { const probe = document.createElement('span'); probe.style.color = 'var(--accent)'; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; })()");
  const quietRow = page.locator(".sidebar-threads > .thread-row", { has: page.getByText("quiet", { exact: true }) });
  await expect(row.locator(".sidebar-icon"), "an unread thread's icon is orange").toHaveCSS("color", accent);
  await expect(quietRow.locator(".sidebar-icon"), "a read thread's icon is not").not.toHaveCSS("color", accent);
  await expectRowLaidOut(row, "default text");
  const names = page.locator(".sidebar-threads > .thread-row .sidebar-name");
  const [home, quiet] = await Promise.all([edgesOf(names.filter({ hasText: "main" })), edgesOf(names.filter({ hasText: "quiet" }))]);
  expect(quiet.left, "a row's name lines up with home's").toBe(home.left);

  await page.getByRole("button", { name: "kestrel", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "New folder…" }).click();
  const newFolder = page.getByRole("dialog", { name: "New folder" });
  await newFolder.getByLabel("Name").fill("Shelf");
  await newFolder.getByRole("button", { name: "Create", exact: true }).click();
  await expect(newFolder).toBeHidden();
  const folder = page.getByRole("group", { name: "Folder Shelf" });
  await row.dragTo(folder.getByRole("button", { name: "Shelf", exact: true }));
  await expect(folder.getByText(long, { exact: true })).toBeVisible();
  const shelf = folder.getByRole("button", { name: "Shelf", exact: true });
  await shelf.click();
  await expect(shelf).toHaveAttribute("aria-expanded", "false");
  await expect(row, "a shut folder keeps a thread with unread messages in view").toBeVisible();
  await expect(row.locator(".sidebar-icon"), "still orange").toHaveCSS("color", accent);
  await expect(folder.locator(".folder-row .sidebar-unread"), "so the folder counts none itself").toHaveCount(0);
  await shelf.click();
  await expect(row).toBeVisible();

  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(row.locator(".sidebar-item > .sr-only")).toHaveText("(1 unread message)");
  await expectRowLaidOut(row, "largest text");

  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  await expectRowLaidOut(row, "narrowest phone");
  await finish();
});

async function expectCharacterRowLaidOut(row: Locator, where: string): Promise<void> {
  const item = row.locator(".sidebar-item");
  expect(await item.evaluate(spill), `${where}: nothing spills out of the row`).toBe(0);
  const around = await edgesOf(item);
  const parts = await Promise.all([".avatar", ".sidebar-name", ".sidebar-later-count", ".sidebar-unread"].map((selector) => edgesOf(item.locator(selector))));
  for (const [index, part] of parts.entries()) {
    expect(part.left, `${where}: part ${String(index)} starts inside the row`).toBeGreaterThanOrEqual(around.left);
    expect(part.right, `${where}: part ${String(index)} ends inside the row`).toBeLessThanOrEqual(around.right);
    expect(Math.abs((part.top + part.bottom) / 2 - (around.top + around.bottom) / 2), `${where}: part ${String(index)} sits on the row's midline`).toBeLessThanOrEqual(1.5);
    const next = parts[index + 1];
    if (next !== undefined) expect(part.right, `${where}: part ${String(index)} ends before the next starts`).toBeLessThanOrEqual(next.left);
  }
}

test("another character's unread replies and threads marked for later count on its row and in the tab's title, and the switcher goes back to its thread", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "kestrel");
  await createThread(page, "kestrel", "quiet");
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(page.locator(".sidebar-threads .thread-row", { has: page.getByText("quiet", { exact: true }) }).locator(".sidebar-item")).toHaveAttribute("aria-description", "marked for later");
  await createCharacter(page, "wren");
  await expect(page).toHaveTitle("main · wren");
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto("/workspace/kestrel/main");
  await send(other, "written from another tab");
  await other.close();
  const kestrel = page.locator(".character-row", { has: page.getByText("kestrel", { exact: true }) });
  await expect(kestrel.locator(".sidebar-unread [aria-hidden]")).toHaveText("1");
  await expect(kestrel.locator(".sidebar-later-count > span[aria-hidden]")).toHaveText("1");
  const quiet = await page.locator(".sidebar-threads .sidebar-time").first().evaluate((node: Coloured) => node.ownerDocument.defaultView?.getComputedStyle(node).color);
  await expect(kestrel.locator(".sidebar-later-count"), "the later mark is as quiet as a row's time, not orange like an unread count").toHaveCSS("color", quiet ?? "");
  await expect(page).toHaveTitle("(1) main · wren");
  await expectCharacterRowLaidOut(kestrel, "default text");

  const switcher = page.getByRole("dialog", { name: "Command palette" });
  await page.getByRole("button", { name: /^Find a thread or command/ }).click();
  await expect(switcher.getByRole("option").first()).toHaveText(/^Open quiet.*kestrel$/);
  await page.keyboard.press("Enter");
  await expect(page.locator(".topbar-thread")).toHaveText("quiet");
  await expect(page).toHaveURL(/\/workspace\/kestrel\/quiet$/);
  await expect(page).toHaveTitle("(1) quiet · kestrel");
  await page.getByRole("button", { name: /^Find a thread or command/ }).click();
  await expect(switcher.getByRole("option").first()).toHaveText(/^Open main.*wren$/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/workspace\/wren\/main$/);
  await expect(kestrel.locator(".sidebar-unread [aria-hidden]")).toHaveText("1");

  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(kestrel.locator(".sidebar-unread [aria-hidden]")).toHaveText("1");
  await expectCharacterRowLaidOut(kestrel, "largest text");
  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  await expectCharacterRowLaidOut(kestrel, "narrowest phone");
  await finish();
});

interface Weighted { ownerDocument: { defaultView: { getComputedStyle: (part: Weighted) => { fontWeight: string } } | null } }
const weightOf = async (part: Locator) => await part.evaluate((label: Weighted) => label.ownerDocument.defaultView?.getComputedStyle(label).fontWeight);
interface Colored { ownerDocument: { defaultView: { getComputedStyle: (part: Colored) => { color: string } } | null } }
const colorOf = async (part: Locator) => await part.evaluate((label: Colored) => label.ownerDocument.defaultView?.getComputedStyle(label).color);

async function rowAction(page: Page, label: string, item: string): Promise<void> {
  await page.getByRole("button", { name: `Options for ${label}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("the open character's + starts a thread from its row, after its name and before its options button, threads on hold wait in an On hold group at the end of their folder or of the loose threads, a step further in and drawn dimmer, and archived threads sit below a line under the folders, unlike a folder, at the largest text and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  const long = "a-character-whose-name-runs-on-past-the-sidebar";
  await signIn(page);
  await createCharacter(page, long);
  for (const name of ["kept", "resting", "paused", "gone"]) await createThread(page, long, name);
  await page.getByRole("button", { name: long, exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "New folder…" }).click();
  const newFolder = page.getByRole("dialog", { name: "New folder" });
  await newFolder.getByLabel("Name").fill("Shelf");
  await newFolder.getByRole("button", { name: "Create", exact: true }).click();
  await expect(newFolder).toBeHidden();
  for (const name of ["kept", "resting"]) {
    await rowAction(page, name, "Move to folder…");
    const move = page.getByRole("dialog", { name: `Move “${name}”` });
    await move.getByRole("combobox").selectOption("Shelf");
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await expect(move).toBeHidden();
  }
  for (const name of ["resting", "paused"]) await rowAction(page, name, "Put on hold");
  await rowAction(page, "gone", "Archive…");
  const archive = page.getByRole("dialog", { name: "Archive “gone”?" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(archive).toBeHidden();
  const character = page.locator(".character-row", { has: page.getByRole("button", { name: "New thread", exact: true }) });
  const item = character.locator(".sidebar-item");
  const shelf = page.getByRole("group", { name: "Folder Shelf" });
  const folder = shelf.locator(":scope > .folder-row .sidebar-item");
  const looseHold = page.locator(".sidebar-threads > [role=group][aria-label='On hold'] > .folder-row .sidebar-item");
  const shelfHold = shelf.getByRole("group", { name: "On hold" }).locator(":scope > .folder-row .sidebar-item");
  const kept = shelf.locator(".thread-row", { has: page.getByText("kept", { exact: true }) }).locator(".sidebar-icon");
  const held = shelf.locator(".thread-row", { has: page.getByText("resting", { exact: true }) }).locator(".sidebar-item");
  const archived = page.getByRole("group", { name: "Archived" }).locator(".folder-row .sidebar-item");
  await expect(archived.locator(".sidebar-time")).toHaveText("1");
  await expect(looseHold.locator(".sidebar-time"), "the loose threads' On hold group starts shut").toHaveText("1");
  await expect(page.getByText("paused", { exact: true })).toBeHidden();
  await shelfHold.click();
  await expect(held).toBeVisible();

  const measure = async (where: string) => {
    await page.mouse.move(0, 0);
    const [box, line, hold, group, icon, count, time] = await Promise.all([edgesOf(shelf), edgesOf(page.locator(".sidebar-divider")), edgesOf(looseHold), edgesOf(archived), edgesOf(archived.locator("svg")),
      edgesOf(archived.locator(".sidebar-time")), edgesOf(page.locator(".sidebar-threads > .thread-row .sidebar-time").first())]);
    const [paused, inner, step, resting] = await Promise.all([edgesOf(looseHold.locator("svg")), edgesOf(shelfHold), edgesOf(shelfHold.locator("svg")), edgesOf(held.locator(".sidebar-icon"))]);
    expect(hold.bottom, `${where}: the loose threads' On hold group stays above the folders`).toBeLessThanOrEqual(box.top);
    expect(Math.abs(paused.left - icon.left), `${where}: and its icon lines up with Archived's`).toBeLessThanOrEqual(1);
    expect(inner.bottom, `${where}: the folder's On hold group sits inside it, after its threads`).toBeGreaterThan((await edgesOf(kept)).bottom);
    expect(Math.abs(step.left - (await edgesOf(kept)).left), `${where}: its icon lines up with the folder's threads'`).toBeLessThanOrEqual(1);
    expect(resting.left - step.left, `${where}: and its threads sit one step further in`).toBeGreaterThanOrEqual(12);
    expect(line.top, `${where}: the line sits below the folders`).toBeGreaterThanOrEqual(box.bottom);
    expect(line.bottom, `${where}: and above the archived threads`).toBeLessThanOrEqual(group.top);
    expect(Math.abs(line.left - icon.left), `${where}: the line starts where the groups' icons do`).toBeLessThanOrEqual(1);
    expect(Math.abs(count.right - time.right), `${where}: the shut Archived group's count lines up with the threads' times`).toBeLessThanOrEqual(1);
    expect(await weightOf(archived.locator(".sidebar-name")), `${where}: a group's name isn't drawn like a folder's`).not.toBe(await weightOf(folder.locator(".sidebar-name")));
    expect(await weightOf(shelfHold.locator(".sidebar-name")), `${where}: nor is On hold's`).toBe(await weightOf(archived.locator(".sidebar-name")));
    expect(await colorOf(held.locator(".sidebar-name")), `${where}: the thread on hold is drawn dimmer than the others`).not.toBe(await colorOf(page.locator(".sidebar-threads .thread-row:not(.folder-row) .sidebar-item:not(.held):not(.on) .sidebar-name").first()));
    await character.hover();
    const [around, name, start, more] = await Promise.all([edgesOf(item), edgesOf(item.locator(".sidebar-name")), edgesOf(character.getByRole("button", { name: "New thread", exact: true })), edgesOf(character.locator(".thread-more"))]);
    expect(name.right, `${where}: the name ends before the + starts`).toBeLessThanOrEqual(start.left);
    expect(start.right, `${where}: the + ends before the options button starts`).toBeLessThanOrEqual(more.left);
    expect(more.right, `${where}: the options button stays inside the row`).toBeLessThanOrEqual(around.right);
    expect(Math.abs((start.top + start.bottom) / 2 - (around.top + around.bottom) / 2), `${where}: the + sits on the row's midline`).toBeLessThanOrEqual(1.5);
  };
  await measure("default text");
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(archived.locator(".sidebar-time")).toHaveText("1");
  await measure("largest text");
  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  await measure("narrowest phone");

  await character.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page.getByRole("dialog", { name: `New thread with ${long}` })).toBeVisible();
  await finish();
});

test.describe("on a touch screen", () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 1000, height: 700 } });

  test("each row shows its options button after its time without a hover, and the open character's + sits between its row and its options button", async ({ page }) => {
    const finish = await watchPage(page);
    await signIn(page);
    await createCharacter(page, "plover");
    const row = page.locator(".sidebar-threads .thread-row", { has: page.getByText("main", { exact: true }) });
    const more = row.locator(".thread-more");
    await expect(more).toBeVisible();
    const [time, options, around] = await Promise.all([edgesOf(row.locator(".sidebar-time")), edgesOf(more), edgesOf(row)]);
    expect(time.right).toBeLessThanOrEqual(options.left);
    expect(options.right).toBeLessThanOrEqual(around.right);
    expect(await more.evaluate((button: { ownerDocument: { defaultView: { getComputedStyle: (part: unknown) => { opacity: string } } | null } }) => button.ownerDocument.defaultView?.getComputedStyle(button).opacity)).toBe("1");
    const character = page.locator(".character-row", { has: page.getByRole("button", { name: "New thread", exact: true }) });
    const [item, start, characterMore] = await Promise.all([edgesOf(character.locator(".sidebar-item")), edgesOf(character.getByRole("button", { name: "New thread", exact: true })), edgesOf(character.locator(".thread-more"))]);
    expect(item.right, "the character's + comes after its row").toBeLessThanOrEqual(start.left);
    expect(start.right, "and before its options button").toBeLessThanOrEqual(characterMore.left);
    await finish();
  });
});

interface Styled { ownerDocument: { defaultView: { getComputedStyle: (part: Styled) => { color: string; fontSize: string } } | null } }
const looks = (part: Styled) => { const style = part.ownerDocument.defaultView?.getComputedStyle(part); return [style?.color, Number.parseFloat(style?.fontSize ?? "0")] as const; };
const midline = (edges: Edges) => (edges.top + edges.bottom) / 2;

test("the context chip sits in the top bar without widening it, at the largest text and the narrowest desktop, and its dialog lines each limit up with its bar, on the narrowest phone too", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "petrel");
  await send(page, "hello there");
  const chip = page.getByRole("button", { name: /^Context \d+%$/ });
  const dialog = page.getByRole("dialog", { name: "Compact context" });
  const measureDialog = async (where: string, oneLine: boolean) => {
    const rows = dialog.locator(".context-limit");
    await expect(rows).toHaveCount(3);
    expect(await dialog.locator("form").evaluate(spill), `${where}: nothing spills out of the dialog`).toBe(0);
    const [rule, list] = await Promise.all([edgesOf(dialog.locator(".context-limits > p")), edgesOf(dialog.locator(".context-limit-list"))]);
    expect(list.top - rule.bottom, `${where}: the limits sit a little under the rule`).toBeGreaterThanOrEqual(8);
    expect(list.top - rule.bottom, `${where}: the limits sit a little under the rule`).toBeLessThanOrEqual(12);
    const [ruleLooks, nameLooks, valueLooks] = await Promise.all([dialog.locator(".context-limits > p").evaluate(looks), rows.first().locator("dt").evaluate(looks), rows.first().locator("dd").evaluate(looks)]);
    expect(nameLooks[1], `${where}: the limits are smaller than the rule`).toBeLessThan(ruleLooks[1]);
    expect(nameLooks[0], `${where}: a limit's name is quieter than its value`).not.toBe(valueLooks[0]);
    let above: Edges | undefined;
    for (const index of [0, 1, 2]) {
      const row = rows.nth(index);
      const [name, value, words, bar] = await Promise.all([edgesOf(row.locator("dt")), edgesOf(row.locator("dd")), edgesOf(row.locator("dd > span").first()), edgesOf(row.locator(".budget-chip-bar"))]);
      expect(value.right, `${where}: row ${String(index)}'s value ends at the list's right edge`).toBeCloseTo(list.right, 0);
      expect([bar.right, bar.right - bar.left], `${where}: row ${String(index)}'s bar is last and full width`).toEqual([value.right, 56]);
      expect(Math.abs(midline(bar) - midline(words)), `${where}: row ${String(index)}'s bar sits on its number's midline`).toBeLessThanOrEqual(1);
      expect(bar.left - words.right, `${where}: row ${String(index)}'s bar keeps a little way from its number`).toBeCloseTo(10, 0);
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

  await page.getByRole("button", { name: "main", exact: true }).click();
  await page.setViewportSize({ width: 280, height: 653 });
  await expect(page.locator(".shell")).toHaveAttribute("data-layout", "mobile");
  await expect(chip).toBeHidden();
  await page.getByRole("button", { name: "Thread options" }).click();
  await page.getByRole("menuitem", { name: "Compact context…" }).click();
  await measureDialog("narrowest phone", false);
  await finish();
});

test("a dialog's text boxes are as many lines tall as their rows, at the default and the largest text size", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "tern");
  await createThread(page, "tern", "notes");
  for (const size of ["default", "larger"]) {
    if (size === "larger") {
      await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
      await page.reload();
      await expect(page.locator(".topbar-thread")).toHaveText("notes");
    }
    await page.getByRole("button", { name: "New thread", exact: true }).click();
    const fresh = page.getByRole("dialog", { name: "New thread with tern" });
    await expect(fresh).toBeVisible();
    await expectTextBoxesAsTallAsTheirRows(page, `New thread at the ${size} size`);
    await page.keyboard.press("Escape");
    await expect(fresh).toBeHidden();
    await page.getByRole("button", { name: "Options for notes", exact: true }).click();
    await page.getByRole("menuitem", { name: "Thread settings…" }).click();
    await expect(page.getByRole("dialog", { name: /Thread settings/ })).toBeVisible();
    await expectTextBoxesAsTallAsTheirRows(page, `Thread settings at the ${size} size`);
    await page.keyboard.press("Escape");
  }
  await finish();
});
