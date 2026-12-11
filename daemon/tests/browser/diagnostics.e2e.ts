import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, signIn, watchPage } from "./helpers.ts";

interface Box { x: number; y: number; width: number; height: number }

function row(part: Locator, label: string): Locator {
  return part.locator(".kv-row").filter({ has: part.page().locator(":scope > dt", { hasText: new RegExp(`^${label}$`) }) }).first();
}

async function box(part: Locator): Promise<Box> {
  const found = await part.boundingBox();
  if (found === null) throw new Error("a part of the details is not on the page");
  return found;
}

async function resize(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  const sidebar = page.getByRole("complementary", { name: "Characters and threads" });
  await (size.width > 700 ? expect(sidebar).toBeVisible() : expect(sidebar).toBeHidden());
  await expect(page.locator(".settings-nav-mobile")).toHaveCount(size.width > 700 ? 0 : 1);
}

test("at phone width the diagnostics page keeps its details on the screen, and a desktop puts each detail beside its label", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  await page.evaluate("location.hash = '#settings/diagnostics'");
  const details = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Details", exact: true }) });
  await expect(row(details, "Configuration folder").locator(":scope > dd")).not.toBeEmpty();

  await resize(page, { width: 390, height: 844 });
  expect(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")).toBe(0);
  const folder = await box(row(details, "Configuration folder").locator(":scope > dd"));
  expect(folder.x + folder.width).toBeLessThanOrEqual(390);

  await resize(page, { width: 1440, height: 1000 });
  const tokens = row(details, "Tokens");
  const [wideLabel, wideValue] = [await box(tokens.locator(":scope > dt")), await box(tokens.locator(":scope > dd"))];
  expect(wideValue.x).toBeGreaterThan(wideLabel.x + wideLabel.width);
  expect(Math.abs(wideValue.y - wideLabel.y)).toBeLessThan(2);
  await finish();
});
