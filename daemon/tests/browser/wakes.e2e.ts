import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, send, signIn, watchPage } from "./helpers.ts";
import { THEME_STORAGE_KEY } from "../../src/browser/theme.ts";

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

function scheduleItem(page: Page, name: string): Locator {
  return page.locator(".sc-item[data-state]").filter({ has: page.locator(".sc-name", { hasText: new RegExp(`^${name}`) }) });
}

function fact(page: Page, name: string): Locator {
  return page.locator(".sc-facts > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${name}$`) }) }).locator("dd");
}

test("a schedule file in the workspace shows under Scheduled, whose own page runs it now, pauses and resumes it and lists what each run did, and its switch pauses it from the list", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  const workspace = await workspaceOf(page);
  await writeFile(join(workspace, "lamp.md"), LAMP);

  const sidebar = page.getByRole("complementary", { name: "Characters and threads" });
  const entry = sidebar.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /^Scheduled/ });
  await entry.click();
  await expect(page).toHaveURL(/#scheduled$/);
  await expect(page).toHaveTitle("Scheduled · ada");
  await expect(page.getByRole("heading", { name: "Scheduled", exact: true, level: 1 })).toBeVisible();
  await expect(entry).toHaveAttribute("aria-current", "page");

  const lamp = scheduleItem(page, "lamp");
  await expect(lamp).toHaveAttribute("data-state", "next");
  await expect(lamp.locator(".sc-when")).toHaveText("Every 6h");
  await expect(lamp.locator(".sc-status")).toContainText("hasn't woken ada yet");

  await lamp.locator(".sc-open").click();
  await expect(page).toHaveURL(/#schedule\/lamp$/);
  await expect(page).toHaveTitle("lamp · ada");
  await expect(entry).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".sc-card .prose")).toHaveText("Trim the lamp and say how it burns.");
  await expect(fact(page, "File")).toHaveText("lamp.md");
  const history = page.getByRole("region", { name: "History" });
  await expect(history.getByText("It hasn't run yet.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Run now", exact: true }).click();
  await expect(page.locator(".toast").filter({ hasText: "Started" })).toBeVisible();
  const run = history.locator(".feed-run").first();
  await expect(run.locator(".feed-sent")).toContainText("The wick is trimmed, and the oil should last until Thursday.", { timeout: 20_000 });
  await expect(run.locator(".feed-run-note")).toHaveText("run by hand");
  await expect(fact(page, "Status")).toContainText("last woke ada");
  await expect(run.locator(".feed-running")).toHaveCount(0);

  await page.getByRole("button", { name: "Pause lamp", exact: true }).click();
  await page.getByRole("menuitem", { name: "Until you resume it", exact: true }).click();
  await expect(fact(page, "Status")).toHaveText("Paused by you");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause lamp", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "All schedules", exact: true }).click();
  await expect(page).toHaveURL(/#scheduled$/);
  const on = lamp.getByRole("switch", { name: "lamp on" });
  await expect(on).toHaveAttribute("aria-checked", "true");
  await on.click();
  await expect(lamp).toHaveAttribute("data-state", "paused");
  await expect(on).toHaveAttribute("aria-checked", "false");
  await on.click();
  await expect(lamp).toHaveAttribute("data-state", "next");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sidebar).toBeHidden();
  expect(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")).toBe(0);
  await expect(lamp.locator(".sc-when")).toBeVisible();
  await expect(on).toBeVisible();
  await finish();
});

test("a schedule's runs make its own scheduled conversation, kept out of the thread list and opened from Scheduled, where a message is answered from a chat thread; a running wake is stopped from its schedule's history, and All runs lists every run", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "ada");
  const workspace = await workspaceOf(page);
  await writeFile(join(workspace, "lamp.md"), LAMP);
  await writeFile(join(workspace, "beacon.md"), BEACON);
  await page.evaluate("location.hash = '#schedule/lamp'");
  const sidebar = page.getByRole("complementary", { name: "Characters and threads" });
  const history = page.getByRole("region", { name: "History" });
  await page.getByRole("button", { name: "Run now", exact: true }).click();
  await expect(history.locator(".feed-run .feed-sent")).toContainText("The wick is trimmed", { timeout: 20_000 });
  await expect(sidebar.locator(".sidebar-list .sidebar-name")).toHaveText(["main"]);

  await history.getByRole("button", { name: "Open as a conversation", exact: true }).click();
  await expect(page.locator(".topbar-name")).toHaveText("ada");
  await expect(page.locator(".topbar-title .topbar-crumb")).toHaveText("Scheduled");
  const head = page.locator(".feed-head");
  await expect(head.locator("code")).toHaveText("lamp.md");
  await expect(head).toContainText("last woke ada");
  await expect(sidebar.getByRole("button", { name: /^Scheduled/ })).toHaveAttribute("aria-current", "page");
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

  await page.locator(".topbar-title .topbar-crumb").click();
  await expect(page).toHaveURL(/#scheduled$/);
  await scheduleItem(page, "beacon").locator(".sc-open").click();
  await page.getByRole("button", { name: "Run now", exact: true }).click();
  const running = history.locator(".feed-run").first();
  await expect(running.locator(".feed-running")).toHaveText("running", { timeout: 20_000 });
  await expect(page.locator(".sc-title .sc-mark")).toHaveAttribute("title", "In a wake now");
  await running.getByRole("button", { name: "Stop this wake", exact: true }).click();
  await expect(running.locator(".feed-run-ended")).toHaveText("Stopped by you", { timeout: 20_000 });
  await expect(running.locator(".feed-running")).toHaveCount(0);

  await page.getByRole("button", { name: "All schedules", exact: true }).click();
  await page.getByRole("tab", { name: "All runs", exact: true }).click();
  await expect(page).toHaveURL(/#scheduled\/runs$/);
  await expect(page).toHaveTitle("Scheduled · ada");
  const runs = page.locator(".feed-run");
  await expect(runs.locator(".feed-run-name")).toHaveText(["beacon", "lamp"]);
  await expect(runs.nth(1).locator(".feed-sent")).toContainText("The wick is trimmed, and the oil should last until Thursday.");
  await runs.nth(1).locator(".feed-fold > summary").first().click();
  await expect(runs.nth(1).locator(".feed-fold .prose").first()).toContainText("Trim the lamp and say how it burns.");
  await runs.nth(1).locator(".feed-run-name").click();
  await expect(page).not.toHaveURL(/#scheduled/);
  await expect(head.locator("code")).toHaveText("lamp.md");
  await finish();
});

test("the Scheduled pages meet WCAG 2.2 AA as axe checks them, in the default and the fog theme", async ({ page }) => {
  await signIn(page);
  await createCharacter(page, "ada");
  const workspace = await workspaceOf(page);
  await writeFile(join(workspace, "lamp.md"), LAMP);
  await writeFile(join(workspace, "broken.md"), "---\nscheduled:\n  every: soon\n---\nNever.\n");
  await page.evaluate("location.hash = '#schedule/lamp'");
  await page.getByRole("button", { name: "Run now", exact: true }).click();
  await expect(page.getByRole("region", { name: "History" }).locator(".feed-sent")).toContainText("The wick is trimmed", { timeout: 20_000 });
  const found: Record<string, string[]> = {};
  for (const theme of ["default", "fog"]) {
    await page.evaluate(([key, value]) => { localStorage.setItem(key, value); }, [THEME_STORAGE_KEY, theme] as const);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const [hash, ready] of [["#scheduled", ".sc-item"], ["#scheduled/runs", ".feed-run"], ["#schedule/lamp", ".sc-history .feed-run"]] as const) {
      await page.evaluate(`location.hash = '${hash}'`);
      await expect(page.locator(ready).first()).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      const seen = violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id} (${violation.help}): ${node.html}`));
      if (seen.length > 0) found[`${theme} ${hash}`] = seen;
    }
  }
  expect(found).toEqual({});
});
