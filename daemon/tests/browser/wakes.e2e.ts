import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";
import { createCharacter, signIn, watchPage } from "./helpers.ts";

test.use({ schedules: true });

const LAMP = `---
scheduled:
  every: 6h
---
Trim the lamp and say how it burns.
`;

test("a schedule file in the workspace shows on the Wakes page, where it is run once, paused and resumed, and each change is in the record", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  await page.evaluate("location.hash = '#settings/diagnostics'");
  const details = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Details", exact: true }) });
  const configDir = await details.locator(".kv-row").filter({ has: page.locator(":scope > dt", { hasText: /^Configuration folder$/ }) }).first().locator(":scope > dd").textContent();
  if (configDir === null) throw new Error("the details show no configuration folder");
  const workspace = join(configDir, "characters/ada/workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "lamp.md"), LAMP);

  await page.getByRole("button", { name: "the Wakes page", exact: true }).click();
  await expect(page).toHaveURL(/#wakes$/);
  await expect(page).toHaveTitle("Wakes · ada");
  await expect(page.getByRole("heading", { name: "Wakes", exact: true, level: 1 })).toBeVisible();
  const inSidebar = page.getByRole("complementary", { name: "Characters and threads" }).locator(".sidebar-item.system").filter({ hasText: "Wakes" });
  await expect(inSidebar).toHaveAttribute("aria-current", "page");

  const lamp = page.locator(".wk-row[data-state]").filter({ has: page.getByRole("button", { name: "lamp", exact: true }) });
  await expect(lamp).toHaveAttribute("data-state", "next");
  await expect(lamp.locator(".wk-file")).toHaveText("lamp.md");
  await expect(lamp.locator(".wk-what")).toContainText("Every 6h, posts in");
  await expect(lamp.locator(".wk-status")).toContainText("hasn't woken ada yet");
  await expect(page.getByText("No wake has run yet.", { exact: true })).toBeVisible();

  await lamp.getByRole("button", { name: "lamp", exact: true }).click();
  await expect(lamp.locator(".wk-detail .prose")).toHaveText("Trim the lamp and say how it burns.");
  await lamp.getByRole("button", { name: "Run once now", exact: true }).click();
  await expect(page.locator(".toast").filter({ hasText: "Started" })).toBeVisible();
  const wake = page.locator(".wk-wake").first();
  await expect(wake.locator(".out")).toHaveText("Nothing sent", { timeout: 20_000 });
  await expect(wake.locator(".by")).toHaveText("lamp run by hand");
  await expect(lamp.locator(".wk-status")).toContainText("last woke ada");
  await expect(page.locator(".wk-now")).toHaveCount(0);

  await lamp.getByRole("button", { name: "Pause lamp", exact: true }).click();
  await page.getByRole("menuitem", { name: "Until you resume it", exact: true }).click();
  await expect(lamp).toHaveAttribute("data-state", "paused");
  await expect(lamp.locator(".wk-status")).toHaveText("Paused by you");
  await lamp.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(lamp).toHaveAttribute("data-state", "next");
  await expect(lamp.getByRole("button", { name: "Pause lamp", exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "Changes", exact: true }).click();
  const entered = page.locator(".wk-change > span:not(.where)");
  await expect(entered.nth(0)).toHaveText('You resumed "lamp"');
  await expect(entered.nth(1)).toHaveText('You paused "lamp"');
  await expect(page.locator(".wk-record")).toContainText("It is kept on this machine only: no remote is set.");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("complementary", { name: "Characters and threads" })).toBeHidden();
  expect(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")).toBe(0);
  await expect(lamp.locator(".wk-file")).toBeVisible();
  await finish();
});
