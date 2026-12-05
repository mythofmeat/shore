import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, PASSWORD, send } from "./helpers.ts";
import { SETTINGS_PAGES } from "../../src/browser/app/routing.ts";
import { THEME_STORAGE_KEY } from "../../src/browser/theme.ts";

const WCAG_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function problems(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze();
  return violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id} (${violation.help}): ${node.html}`));
}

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
    await page.getByRole("button", { name: "New character", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "New character" })).toBeVisible();
    await check("new character dialog");
    await page.keyboard.press("Escape");
    await createCharacter(page, "wren");
    await send(page, "hello there");
    await check("chat");
    for (const { id, label } of SETTINGS_PAGES) {
      await page.goto(`${new URL(page.url()).pathname}#settings/${id}`);
      await expect(page.getByRole("heading", { name: label, level: 1 })).toBeVisible();
      await check(`settings: ${label}`);
    }

    expect(found).toEqual({});
  });
}
