import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, send, signIn, watchPage } from "./helpers.ts";

test.use({ schedules: true });

const LAMP = `---
scheduled:
  every: 6h
---
Trim the lamp and say how it burns.
`;

const BEACON = `---
scheduled:
  every: 12h
---
Keep the beacon lit.
`;

async function workspaceOf(page: Page): Promise<string> {
  await page.evaluate("location.hash = '#settings/diagnostics'");
  const details = page.locator(".settings-section").filter({ has: page.getByRole("heading", { name: "Details", exact: true }) });
  const configDir = await details.locator(".kv-row").filter({ has: page.locator(":scope > dt", { hasText: /^Configuration folder$/ }) }).first().locator(":scope > dd").textContent();
  if (configDir === null) throw new Error("the details show no configuration folder");
  const workspace = join(configDir, "characters/ada/workspace");
  await mkdir(workspace, { recursive: true });
  return workspace;
}

function scheduleRow(page: Page, name: string): Locator {
  return page.locator(".wk-row[data-state]").filter({ has: page.getByRole("button", { name, exact: true }) });
}

test("a schedule file in the workspace shows on the Wakes page, where it is run once, paused and resumed", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  const workspace = await workspaceOf(page);
  await writeFile(join(workspace, "lamp.md"), LAMP);

  await page.getByRole("button", { name: "the Wakes page", exact: true }).click();
  await expect(page).toHaveURL(/#wakes$/);
  await expect(page).toHaveTitle("Wakes · ada");
  await expect(page.getByRole("heading", { name: "Wakes", exact: true, level: 1 })).toBeVisible();
  const inSidebar = page.getByRole("complementary", { name: "Characters and threads" }).locator(".sidebar-item.system").filter({ hasText: "Wakes" });
  await expect(inSidebar).toHaveAttribute("aria-current", "page");

  const lamp = scheduleRow(page, "lamp");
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
  await expect(wake.locator(".out")).toHaveText("Sent 1 message", { timeout: 20_000 });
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

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("complementary", { name: "Characters and threads" })).toBeHidden();
  expect(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")).toBe(0);
  await expect(lamp.locator(".wk-file")).toBeVisible();
  await finish();
});

test("a schedule's wakes run in its own scheduled conversation, listed apart from the chat threads, where a running wake is stopped and a message is answered from a chat thread", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  const workspace = await workspaceOf(page);
  await writeFile(join(workspace, "lamp.md"), LAMP);
  await writeFile(join(workspace, "beacon.md"), BEACON);
  await page.evaluate("location.hash = '#wakes'");
  const sidebar = page.getByRole("complementary", { name: "Characters and threads" });
  const scheduled = sidebar.getByRole("group", { name: "Scheduled", exact: true });
  await expect(scheduled).toHaveCount(0);

  const lamp = scheduleRow(page, "lamp");
  await lamp.getByRole("button", { name: "lamp", exact: true }).click();
  await lamp.getByRole("button", { name: "Run once now", exact: true }).click();
  await expect(page.locator(".wk-wake").first().locator(".out")).toHaveText("Sent 1 message", { timeout: 20_000 });
  await expect(scheduled.locator(".sidebar-name")).toHaveText(["All scheduled", "lamp"]);
  await scheduled.getByText("lamp", { exact: true }).click();
  await expect(page.locator(".topbar-name")).toHaveText("ada");
  const head = page.locator(".feed-head");
  await expect(head.locator("code")).toHaveText("lamp.md");
  await expect(head).toContainText("last woke ada");
  await expect(page.getByLabel("Message", { exact: true })).toHaveCount(0);
  await expect(page.getByText("A scheduled conversation. ada writes here when this schedule wakes them.", { exact: false })).toBeVisible();
  const sent = page.locator("article.message.assistant").filter({ hasText: "The wick is trimmed" });
  await expect(sent).toHaveCount(1);
  await expect(page.locator("article.message.user")).toHaveCount(0);

  await sent.hover();
  await sent.getByRole("button", { name: "Respond in…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Respond in…" });
  await expect(dialog.locator(".respond-quote")).toHaveText("The wick is trimmed, and the oil should last until Thursday.");
  await expect(dialog.getByLabel("Answer in")).toHaveValue("main");
  await dialog.getByRole("button", { name: "Respond", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".responding-label")).toHaveText("Responding to “lamp”");
  await send(page, "Will it really last until Thursday?");
  const answer = page.locator("article.message.user").filter({ hasText: "Will it really last until Thursday?" });
  await expect(answer.locator(".responded-quote")).toContainText("Responding to “lamp”");
  await expect(answer.locator(".responded-text")).toHaveText("The wick is trimmed, and the oil should last until Thursday.");
  await expect(page.locator(".responding")).toHaveCount(0);
  await answer.locator(".responded-quote").click();
  await expect(head.locator("code")).toHaveText("lamp.md");
  await expect(sent).toHaveClass(/focused/);
  await expect(sent).not.toHaveClass(/focused/, { timeout: 5_000 });

  await page.evaluate("location.hash = '#wakes'");
  const beacon = scheduleRow(page, "beacon");
  await beacon.getByRole("button", { name: "beacon", exact: true }).click();
  await beacon.getByRole("button", { name: "Run once now", exact: true }).click();
  await expect(scheduled.locator(".sidebar-name")).toHaveText(["All scheduled", "beacon", "lamp"], { timeout: 20_000 });
  await scheduled.getByText("beacon", { exact: true }).click();
  await expect(head).toContainText("A wake is running here", { timeout: 20_000 });
  await head.getByRole("button", { name: "Stop this wake", exact: true }).click();
  await expect(head.locator("code")).toHaveText("beacon.md", { timeout: 20_000 });
  await page.evaluate("location.hash = '#wakes'");
  await expect(page.locator(".wk-wake").first().locator(".out")).toHaveText("Stopped by you");

  await scheduled.getByText("All scheduled", { exact: true }).click();
  await expect(page).toHaveURL(/#scheduled$/);
  await expect(page).toHaveTitle("All scheduled · ada");
  const runs = page.locator(".feed-run");
  await expect(runs.locator(".feed-run-name")).toHaveText(["beacon", "lamp"]);
  await expect(runs.nth(1).locator(".feed-sent")).toContainText("The wick is trimmed, and the oil should last until Thursday.");
  await runs.nth(1).locator(".feed-fold > summary").first().click();
  await expect(runs.nth(1).locator(".feed-fold .prose").first()).toContainText("Trim the lamp and say how it burns.");
  await runs.nth(1).locator(".feed-run-name").click();
  await expect(page).not.toHaveURL(/#scheduled$/);
  await expect(head.locator("code")).toHaveText("lamp.md");
  await finish();
});
