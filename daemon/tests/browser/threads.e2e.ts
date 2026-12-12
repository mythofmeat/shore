import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createThread, openNewThreadDialog, send, signIn, watchPage } from "./helpers.ts";

interface Spacing { lineHeight: string; paddingTop: string; paddingBottom: string; borderTopWidth: string; borderBottomWidth: string }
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
  const selectors = [".sidebar-icon", ".sidebar-name", ".sidebar-tags", ".sidebar-locked", ".sidebar-draft"];
  const parts = await Promise.all(selectors.map((selector) => edgesOf(item.locator(selector))));
  for (const selector of [".sidebar-icon", ".sidebar-locked", ".sidebar-draft"]) expect(await item.locator(selector).evaluate(spill), `${where}: ${selector} is not squeezed`).toBe(0);
  for (const [index, part] of parts.entries()) {
    expect(part.left, `${where}: ${String(selectors[index])} starts inside the row`).toBeGreaterThanOrEqual(around.left);
    expect(part.right, `${where}: ${String(selectors[index])} ends inside the row`).toBeLessThanOrEqual(around.right);
    expect(Math.abs((part.top + part.bottom) / 2 - (around.top + around.bottom) / 2), `${where}: ${String(selectors[index])} sits on the row's midline`).toBeLessThanOrEqual(1.5);
    const next = parts[index + 1];
    if (next !== undefined) expect(part.right, `${where}: ${String(selectors[index])} ends before the next starts`).toBeLessThanOrEqual(next.left);
  }
  await row.hover();
  await expect(row.locator(".sidebar-tags"), `${where}: on hover the tags make way for the options button`).toBeHidden();
  const [draft, more] = await Promise.all([edgesOf(item.locator(".sidebar-draft")), edgesOf(row.locator(".thread-more"))]);
  expect(draft.right, `${where}: the options button leaves the row's marks showing`).toBeLessThanOrEqual(more.left);
  expect(more.right, `${where}: the options button stays inside the row`).toBeLessThanOrEqual(around.right);
}

async function rowAction(page: Page, label: string, item: string): Promise<void> {
  await page.getByRole("button", { name: `Options for ${label}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

async function tagThread(page: Page, name: string, tags: readonly string[]): Promise<void> {
  await rowAction(page, name, "Tags…");
  const dialog = page.getByRole("dialog", { name: `Tags for “${name}”` });
  for (const tag of tags) {
    await dialog.getByLabel("Add a tag").fill(tag);
    await dialog.getByLabel("Add a tag").press("Enter");
  }
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("a row's icon, name, tags, lock and unsent message sit on one line inside it, the icon orange while there are unread messages, and on hover the options button takes the tags' place without covering the marks, at the largest text and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  const long = "a-thread-whose-name-runs-on-well-past-the-sidebar";
  await signIn(page);
  await createCharacter(page, "kestrel");
  await createThread(page, "kestrel", long);
  await tagThread(page, long, ["Shelf", "drafts"]);
  await rowAction(page, long, "Thread settings…");
  const settings = page.getByRole("dialog", { name: /Thread settings/ });
  await settings.getByLabel("Lock the label, purpose, prompt files and tags").check();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings).toBeHidden();
  await page.getByLabel("Message", { exact: true }).fill("words not sent yet");
  await createThread(page, "kestrel", "quiet");
  const other = await page.context().newPage();
  await other.addInitScript("document.hasFocus = () => false");
  await other.goto(`/workspace/kestrel/${long}`);
  await send(other, "written from another tab");
  await other.close();
  const row = page.locator(".sidebar-list .thread-row", { has: page.getByText(long, { exact: true }) });
  await expect(row.locator(".sidebar-item > .sr-only")).toHaveText("(1 unread message)");
  await expect(row.locator(".sidebar-tags")).toContainText("Shelf · drafts");
  const accent = await page.evaluate<string>("(() => { const probe = document.createElement('span'); probe.style.color = 'var(--accent)'; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; })()");
  const quietRow = page.locator(".sidebar-list .thread-row", { has: page.getByText("quiet", { exact: true }) });
  await expect(row.locator(".sidebar-icon"), "an unread thread's icon is orange").toHaveCSS("color", accent);
  await expect(quietRow.locator(".sidebar-icon"), "a read thread's icon is not").not.toHaveCSS("color", accent);
  await expectRowLaidOut(row, "default text");
  const names = page.locator(".sidebar-list .thread-row .sidebar-name");
  const [home, quiet] = await Promise.all([edgesOf(names.filter({ hasText: "main" })), edgesOf(names.filter({ hasText: "quiet" }))]);
  expect(quiet.left, "a row's name lines up with home's").toBe(home.left);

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
  await page.getByRole("button", { name: /^Find a thread or command/ }).click();
  await expect(switcher.getByRole("option").first()).toHaveText(/^Open quiet.*kestrel$/);
  await page.keyboard.press("Enter");
  await expect(page.locator(".topbar-thread")).toHaveText("quiet");
  await expect(page).toHaveURL(/\/workspace\/kestrel\/quiet$/);
  await expect(page).toHaveTitle("(1) quiet · kestrel");
  await expect(lit, "the unread are the open character's own now").toHaveCount(0);
  await page.getByRole("button", { name: /^Find a thread or command/ }).click();
  await expect(switcher.getByRole("option").first()).toHaveText(/^Open main.*wren$/);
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

interface Colored { ownerDocument: { defaultView: { getComputedStyle: (part: Colored) => { color: string } } | null } }
const colorOf = async (part: Locator) => await part.evaluate((label: Colored) => label.ownerDocument.defaultView?.getComputedStyle(label).color);

test("with nothing chosen threads on hold show among the rest, drawn dimmer; the filter shows a tag's threads or hides the ones on hold; archived threads wait below a line in a shut group that counts them; a long character name gives way to the header's buttons, and the filter, its panel and its pills never run off the side, at the largest text and on the narrowest phone", async ({ page }) => {
  const finish = await watchPage(page);
  const long = "a-character-whose-name-runs-on-past-the-sidebar";
  await signIn(page);
  await createCharacter(page, long);
  for (const name of ["kept", "resting", "paused", "gone"]) await createThread(page, long, name);
  for (const name of ["kept", "resting"]) await tagThread(page, name, ["Shelf"]);
  for (const name of ["resting", "paused"]) await rowAction(page, name, "Put on hold");
  await rowAction(page, "gone", "Archive…");
  const archive = page.getByRole("dialog", { name: "Archive “gone”?" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(archive).toBeHidden();
  const list = page.getByRole("navigation", { name: `${long} threads` });
  const rows = () => list.locator(".thread-row .sidebar-item:not(.system) .sidebar-name");
  const filter = page.getByRole("button", { name: "Filter threads" });
  const panel = page.getByRole("dialog", { name: "Filter threads" });
  const pills = page.getByRole("group", { name: "Filters" });
  const clear = pills.getByRole("button", { name: "Clear", exact: true });
  const choose = async (label: string, side: "show" | "hide") => {
    await filter.click();
    await panel.getByRole("button", { name: side === "show" ? new RegExp(`^${label}`) : `Hide ${label}` }).click();
    await page.keyboard.press("Escape");
  };
  const archived = list.getByRole("group", { name: "Archived" }).locator("button.system");
  await expect(rows(), "nothing chosen shows the threads on hold too, and the archived group starts shut").toHaveText(["main", "paused", "resting", "kept"]);
  await expect(archived).toHaveAttribute("aria-expanded", "false");
  await expect(archived.locator(".sidebar-count")).toHaveText("1");
  await filter.click();
  await expect(panel.locator(".filter-label")).toHaveText(["Shelf", "On hold"]);
  await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
  const held = list.locator(".thread-row", { has: page.getByText("resting", { exact: true }) }).locator(".sidebar-item");
  await expect(held).toHaveAttribute("aria-description", "on hold");
  expect(await colorOf(held.locator(".sidebar-name")), "the thread on hold is drawn dimmer than the others").not.toBe(await colorOf(list.locator(".thread-row", { has: page.getByText("kept", { exact: true }) }).locator(".sidebar-name")));
  await choose("Shelf", "show");
  await expect(rows()).toHaveText(["main", "resting", "kept"]);
  await choose("On hold", "hide");
  await expect(rows()).toHaveText(["main", "kept"]);
  await clear.click();
  await expect(rows()).toHaveText(["main", "paused", "resting", "kept"]);
  await choose("On hold", "show");
  await expect(rows()).toHaveText(["main", "paused", "resting"]);
  await clear.click();

  const measure = async (where: string) => {
    await page.mouse.move(0, 0);
    const [last, line, group, icon, count] = await Promise.all([edgesOf(list.locator(".thread-row:has(.sidebar-item:not(.system))").last()), edgesOf(list.locator(".sidebar-divider")), edgesOf(archived), edgesOf(archived.locator("svg")), edgesOf(archived.locator(".sidebar-count"))]);
    expect(line.top, `${where}: the line sits below the threads`).toBeGreaterThanOrEqual(last.bottom);
    expect(line.bottom, `${where}: and above the archived group`).toBeLessThanOrEqual(group.top);
    expect(Math.abs(line.left - icon.left), `${where}: the line starts where the rows' icons do`).toBeLessThanOrEqual(1);
    expect(count.right, `${where}: the archived count stays inside its row`).toBeLessThanOrEqual(group.right);
    const [side, search, button] = await Promise.all([edgesOf(list), edgesOf(page.locator(".sidebar-search")), edgesOf(filter)]);
    expect(search.right, `${where}: the search box stops before the filter button`).toBeLessThanOrEqual(button.left);
    expect(button.right, `${where}: the filter button ends where the list does`).toBeLessThanOrEqual(side.right + 1);
    await filter.click();
    const box = await edgesOf(panel);
    expect([box.left >= side.left - 1, box.right <= side.right + 1], `${where}: the panel stays over the list`).toEqual([true, true]);
    expect(await panel.evaluate(spill), `${where}: nothing in the panel runs off the side`).toBe(0);
    for (const each of await panel.locator(".filter-hide").all()) expect((await edgesOf(each)).right, `${where}: every ⊘ is inside the panel`).toBeLessThanOrEqual(box.right);
    await page.keyboard.press("Escape");
    if (await pills.count() > 0) {
      expect(await pills.evaluate(spill), `${where}: the pills don't run off the side`).toBe(0);
      for (const each of await pills.getByRole("button").all()) expect((await edgesOf(each)).right, `${where}: every pill is inside the row`).toBeLessThanOrEqual(side.right + 1);
    }
    await expectHeaderLaidOut(page, where);
  };
  await measure("default text");
  await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
  await page.reload();
  await expect(archived.locator(".sidebar-count")).toHaveText("1");
  await measure("largest text");
  await tagThread(page, "kept", ["a-tag-whose-name-runs-on", "notes", "ideas", "reading list"]);
  for (const tag of ["a-tag-whose-name-runs-on", "notes", "ideas"]) await choose(tag, "show");
  await choose("reading list", "hide");
  await choose("On hold", "hide");
  await expect(pills.locator(".filter-pill")).toHaveCount(5);
  await measure("largest text with many tags");
  await page.setViewportSize({ width: 280, height: 653 });
  await page.getByRole("button", { name: /^Open sidebar/ }).click();
  await expect.poll(async () => (await edgesOf(page.locator("aside.sidebar"))).left, "the drawer has slid in").toBe(0);
  await measure("narrowest phone");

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
  await expect(list.getByRole("group", { name: "Archived" }).locator("button.system")).toHaveAttribute("aria-expanded", "false");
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
  const picker = page.getByRole("dialog", { name: "Model for the new thread" });
  await picker.getByRole("option", { name: /^anthropic:fast-fixture/ }).click();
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
  await createThread(page, "tern", "notes");
  for (const size of ["default", "larger"]) {
    if (size === "larger") {
      await page.evaluate("localStorage.setItem('shore.font-size', 'larger')");
      await page.reload();
      await expect(page.locator(".topbar-thread")).toHaveText("notes");
    }
    await openNewThreadDialog(page);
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
