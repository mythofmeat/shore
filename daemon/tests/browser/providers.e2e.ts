import type { Locator } from "@playwright/test";

import { expect, test } from "./fixtures.ts";
import { createCharacter, signIn, watchPage } from "./helpers.ts";

interface Styled { scrollWidth: number; clientWidth: number; ownerDocument: { defaultView: { getComputedStyle: (part: Styled) => { fontSize: string; color: string } } | null } }

async function laidOut(part: Locator) {
  const box = await part.boundingBox();
  if (box === null) throw new Error("not laid out");
  const look = await part.evaluate((node: Styled) => {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    return { hidden: node.scrollWidth - node.clientWidth, size: Number.parseFloat(style?.fontSize ?? ""), color: style?.color ?? "" };
  });
  return { ...box, ...look };
}

async function placed(part: Locator) {
  const box = await part.boundingBox();
  if (box === null) throw new Error("not laid out");
  return { top: box.y, bottom: box.y + box.height, middle: box.y + box.height / 2, height: box.height, width: box.width };
}

const level = (...parts: { middle: number }[]) => parts.every((part) => Math.abs(part.middle - (parts[0]?.middle ?? 0)) < 1);

test("a key typed into the Providers page is checked first, never shown again, and can be tested, pinned, unpinned and removed", async ({ page }) => {
  const check = await watchPage(page);
  await signIn(page);
  await page.evaluate("location.hash = '#settings/providers'");
  const card = page.locator(".provider", { has: page.locator(".setting-label", { hasText: /^fixture$/ }) });
  await card.getByRole("button", { name: "Add key", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add API key to fixture" });
  await dialog.getByLabel("Name").fill("spare");
  await dialog.getByLabel("API key", { exact: true }).fill("a-key-the-fixture-turns-away");
  await dialog.getByRole("button", { name: "Add key", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("rejected: HTTP 401");

  await dialog.getByLabel("API key", { exact: true }).fill("private-discovery-fixture-key");
  await dialog.getByRole("button", { name: "Add key", exact: true }).click();
  await expect(dialog).toBeHidden();
  const row = card.locator("li.credential", { hasText: "spare" });
  await expect(row).toContainText("Valid");
  await expect(row).toContainText("Stored on daemon …-key");
  await expect(card.locator("li.credential").first()).toContainText("default");
  await expect(page.locator("body")).not.toContainText("private-discovery-fixture-key");
  await expect(card.locator("li.credential", { hasText: "default" })).toContainText("Unchecked");
  await expect(card.locator("li.credential", { hasText: "default" })).toContainText("In use");

  await row.getByRole("button", { name: "Test", exact: true }).click();
  await expect(page.getByText("spare: 2 models")).toBeVisible();

  const head = card.locator(".provider-head");
  const [title, ready, more] = [await placed(head.locator(".provider-title")), await placed(head.getByText("Ready", { exact: true })), await placed(head.getByRole("button", { name: "Actions for fixture" }))];
  const [details, works, trial, actions] = [await placed(row.locator(".credential-main")), await placed(row.getByText("Valid", { exact: true })), await placed(row.getByRole("button", { name: "Test", exact: true })), await placed(row.getByRole("button", { name: "Actions for spare" }))];
  expect([level(title, ready, more), ready.height < more.height, level(details, works, trial, actions), works.height < trial.height]).toEqual([true, true, true, true]);

  await row.getByRole("button", { name: "Actions for spare" }).click();
  await page.getByRole("menuitem", { name: "Pin this key" }).click();
  await expect(row).toContainText("Pinned");
  await row.getByRole("button", { name: "Actions for spare" }).click();
  const automatic = page.getByRole("menuitem", { name: "Automatic selection", exact: true });
  await expect(automatic).toHaveAccessibleDescription("First working key in order");
  const [label, description] = [await laidOut(automatic.locator(".menu-label")), await laidOut(automatic.getByText("First working key in order"))];
  expect([label.hidden, description.x === label.x, description.y >= label.y + label.height, description.size < label.size, description.color === label.color]).toEqual([0, true, true, true, false]);
  await automatic.click();
  await expect(row).not.toContainText("Pinned");

  await row.getByRole("button", { name: "Actions for spare" }).click();
  await page.getByRole("menuitem", { name: "Remove…" }).click();
  await page.getByRole("dialog", { name: "Remove spare?" }).getByRole("button", { name: "Remove key", exact: true }).click();
  await expect(card.locator("li.credential", { hasText: "spare" })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".settings-nav-mobile")).toBeVisible();
  const narrow = card.locator("li.credential", { hasText: "default" });
  const [line, info, buttons] = [await placed(narrow), await placed(narrow.locator(".credential-main")), await placed(narrow.locator(".actions-row"))];
  expect([info.width, buttons.top >= info.bottom]).toEqual([line.width, true]);
  await check();
});

test.describe("with agy signed in", () => {
  test.use({ agyLogin: true });

  test("another Google account is added and switched to, also while a reply is being written", async ({ page }) => {
    const check = await watchPage(page);
    await page.context().route("https://accounts.google.test/**", (route) => route.fulfill({ body: "Signed in" }));
    await signIn(page);
    await createCharacter(page, "nova");
    const open = () => page.evaluate("location.hash = '#settings/providers'");
    await open();
    const card = page.locator(".provider", { has: page.locator(".setting-label", { hasText: /^agy$/ }) });
    const row = (name: string) => card.locator("li.credential", { has: page.locator(".mono", { hasText: new RegExp(`^${name}$`) }) });
    const [ada, bea] = [row("ada@example.com"), row("bea@example.com")];
    await expect(ada).toContainText("In use");
    await card.getByRole("button", { name: "Add login", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Google login" });
    const opened = page.context().waitForEvent("page");
    await dialog.getByRole("button", { name: "Open sign-in page" }).click();
    await (await opened).close();
    await dialog.getByLabel("Code", { exact: true }).fill("4/bea@example.com");
    await dialog.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByText('Signed in "bea@example.com"; agy still uses "ada@example.com"')).toBeVisible();
    await expect(bea).toContainText("Valid");

    await bea.getByRole("button", { name: "Use bea@example.com" }).click();
    await expect(bea).toContainText("In use");
    await expect(ada).not.toContainText("In use");

    await page.goBack();
    await page.getByLabel("Message", { exact: true }).fill("Which account is this?");
    await page.getByLabel("Message", { exact: true }).press("Enter");
    await expect(page.locator("article.message.assistant")).toContainText("Still thinking");
    await open();
    await ada.getByRole("button", { name: "Use ada@example.com" }).click();
    await expect(ada).toContainText("Next");
    await expect(card).toContainText("Switches to ada@example.com when replies in progress have finished");
    await bea.getByRole("button", { name: "Keep using bea@example.com" }).click();
    await expect(ada).not.toContainText("Next");
    await ada.getByRole("button", { name: "Use ada@example.com" }).click();
    await expect(ada).toContainText("Next");
    await page.goBack();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await open();
    await expect(ada).toContainText("In use");
    await bea.getByRole("button", { name: "Actions for bea@example.com" }).click();
    await page.getByRole("menuitem", { name: "Remove…" }).click();
    await page.getByRole("dialog", { name: "Remove bea@example.com?" }).getByRole("button", { name: "Remove login", exact: true }).click();
    await expect(bea).toHaveCount(0);
    await check();
  });

  test("wakes paused at half of a plan's week wait and say why, and go on once they may use all of it", async ({ page }) => {
    test.setTimeout(90_000);
    const check = await watchPage(page);
    await signIn(page);
    await createCharacter(page, "nova");
    await page.evaluate("location.hash = '#settings/usage'");
    const share = page.getByLabel("Pause wakes: weekly limit");
    const limit = page.locator(".limit", { hasText: "Gemini Models weekly limit" });
    await expect(limit).toContainText("55%");
    await expect(share).toHaveValue("1");
    await share.selectOption("50% of the weekly limit");
    await expect(limit).toContainText("Wakes paused");

    await page.evaluate("location.hash = '#activity'");
    await page.getByRole("button", { name: "New reminder", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New reminder" });
    await dialog.getByLabel("Note").fill("water the beans");
    const soon = new Date(Date.now() + 3000);
    await dialog.getByLabel("When").fill(new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000).toISOString().slice(0, 19));
    await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
    await expect(dialog).toBeHidden();
    const reminder = page.getByRole("list", { name: "Reminders" }).getByRole("listitem");
    await expect(reminder).toContainText("Paused: agy Gemini Models weekly limit is at 55% (limit 50%, wakes paused); resets ", { timeout: 25_000 });

    await reminder.getByRole("button", { name: "Paused", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Usage & limits", level: 1 })).toBeVisible();
    await expect(share).toHaveValue("0.5");
    await share.selectOption("100% of the weekly limit");
    await expect(limit).not.toContainText("Wakes paused");
    await page.goBack();
    const wakes = page.getByRole("button", { name: /^All wakes 1/ });
    await expect(wakes).toBeVisible({ timeout: 25_000 });
    await expect(reminder).toHaveCount(0);
    await wakes.click();
    await page.getByRole("button", { name: /^Open / }).click();
    await expect(page.locator("article.message.assistant")).toContainText("Still thinking");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await check();
  });
});
