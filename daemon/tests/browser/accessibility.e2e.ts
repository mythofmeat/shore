import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createProject, PASSWORD, send } from "./helpers.ts";
import { SETTINGS_PAGES } from "../../src/browser/app/routing.ts";
import { THEME_STORAGE_KEY } from "../../src/browser/theme.ts";

const WCAG_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const FADED_IN = `Promise.allSettled(document.getAnimations()
  .filter((animation) => animation.effect.getComputedTiming().endTime !== Infinity)
  .map((animation) => animation.finished)).then(() => undefined)`;

async function problems(page: Page): Promise<string[]> {
  await page.evaluate(FADED_IN);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze();
  return violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id} (${violation.help}): ${node.html}`));
}

test.use({ wakeSeed: true });

for (const theme of ["default", "fog"]) {
  test(`every screen meets WCAG 2.2 AA as axe checks it, in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript(([key, value]) => { localStorage.setItem(key, value); }, [THEME_STORAGE_KEY, theme] as const);
    const found: Record<string, string[]> = {};
    const check = async (where: string): Promise<void> => {
      const seen = await problems(page);
      if (seen.length > 0) found[where] = seen;
    };

    await page.goto("/workspace");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await check("sign-in");
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    await check("workspace with no character");
    await page.getByRole("complementary", { name: "Characters and threads" }).getByRole("button", { name: "New character", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New character" })).toBeVisible();
    await check("new character dialog");
    await page.keyboard.press("Escape");
    await createCharacter(page, "wren");
    await send(page, "hello there");
    await page.getByRole("button", { name: "Thread options" }).click();
    await page.getByRole("menuitem", { name: "Mark as waiting", exact: true }).click();
    await expect(page.getByRole("group", { name: "Waiting for you" })).toBeVisible();
    await check("chat");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await check("command palette");
    await page.getByLabel("Search commands").fill("thread");
    await check("command palette results");
    await page.keyboard.press("Escape");
    await page.keyboard.press("F1");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
    await check("keyboard shortcuts");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Alt+k");
    await expect(page.locator(".message-hints")).toBeVisible();
    await check("a selected message");
    await page.keyboard.press("Alt+t");
    await page.keyboard.press("Shift+F10");
    await expect(page.locator(".menu-list.point")).toBeVisible();
    await check("a thread's menu in the sidebar");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Thread options" }).click();
    await page.getByRole("menuitem", { name: "Compact…" }).click();
    const compacting = page.getByRole("dialog", { name: "Compact thread" });
    await expect(compacting.locator(".context-limit-list")).toBeVisible();
    await check("compact dialog");
    await compacting.getByLabel("Turns to keep").fill("0");
    await compacting.getByRole("button", { name: "Compact", exact: true }).click();
    await expect(page.locator(".toast").filter({ hasText: "Compacted 1 turn" })).toBeVisible();
    await expect(page.locator(".handover-card")).toBeVisible();
    await check("a compacted thread");
    await page.getByRole("button", { name: "New thread", exact: true }).click();
    await expect(page.locator(".empty-title")).toHaveText("New thread with wren");
    await check("new thread page");
    await send(page, "a thread to archive");
    await expect(page.locator(".topbar-thread")).toHaveText("a thread to archive");
    await page.getByRole("button", { name: "Thread options" }).click();
    await page.getByRole("menuitem", { name: "Archive…" }).click();
    await page.getByRole("dialog", { name: "Archive “a thread to archive”?" }).getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.locator(".topbar-thread")).toHaveText("main");
    await createProject(page, "Garden");
    await check("project page");
    await page.getByRole("button", { name: "Edit project", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Edit Garden" })).toBeVisible();
    await check("project dialog");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "New thread in Garden", exact: true }).click();
    await page.getByRole("button", { name: "Project: Garden. Choose a project", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "No project", exact: true })).toBeVisible();
    await check("new thread page choosing a project");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Sidebar view", exact: true }).click();
    await check("sidebar view menu");
    await page.getByRole("menuitemcheckbox", { name: "Group by project", exact: true }).click();
    await expect(page.locator(".sidebar-list .thread-group-name")).toHaveText(["Projects"]);
    await check("sidebar by project");
    for (const [hash, title] of [["#projects", "Projects"], ["#activity", "Activity"], ["#archived", "Archived"]] as const) {
      await page.goto(`${new URL(page.url()).pathname}${hash}`);
      await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
      await check(title);
    }
    await createCharacter(page, "willow");
    await page.goto(`${new URL(page.url()).pathname}#project/garden`);
    await page.getByRole("button", { name: "Select threads", exact: true }).click();
    await check("project page with threads to choose");
    await page.getByRole("checkbox", { name: /^Slugs/ }).click();
    await check("project page with a thread chosen");
    await page.getByRole("button", { name: "Cancel selecting", exact: true }).click();
    await check("project page with threads");
    for (const list of ["wakes", "quiet", "wrote/garden"]) {
      await page.goto(`${new URL(page.url()).pathname}#activity/${list}`);
      await expect(page.getByRole("list", { name: "Wakes" })).toBeVisible();
      await check(`Activity: ${list}`);
    }
    for (const { id, label } of SETTINGS_PAGES) {
      await page.goto(`${new URL(page.url()).pathname}#settings/${id}`);
      await expect(page.getByRole("heading", { name: label, level: 1 })).toBeVisible();
      await check(`settings: ${label}`);
    }

    expect(found).toEqual({});
  });
}
