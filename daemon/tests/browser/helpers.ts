import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

export async function watchPage(page: Page): Promise<() => Promise<void>> {
  const errors: string[] = [];
  page.on("pageerror", (error) => { errors.push(error.message); });
  await page.addInitScript("window.shorePolicyViolations = []; document.addEventListener('securitypolicyviolation', event => window.shorePolicyViolations.push(event.violatedDirective));");
  return async () => {
    expect(await page.evaluate("window.shorePolicyViolations")).toEqual([]);
    expect(errors).toEqual([]);
  };
}

export const PASSWORD = "browser test password";

export async function connected(page: Page): Promise<void> {
  await expect(page.getByRole("complementary", { name: "Characters and threads" }).getByRole("button", { name: /^New (thread|character)$/ })).toBeEnabled();
}

export async function signIn(page: Page, path = "/workspace"): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await connected(page);
}

export async function createCharacter(page: Page, name: string): Promise<void> {
  await page.locator(".sidebar-character").click();
  await page.getByRole("menuitem", { name: "New character…" }).click();
  const dialog = page.getByRole("dialog", { name: "New character" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".topbar-name")).toHaveText(name);
}

export async function createThread(page: Page, character: string, name: string): Promise<void> {
  await page.getByRole("button", { name: "New thread", exact: true }).click();
  await expect(page.locator(".empty-title")).toHaveText(`New thread with ${character}`);
  await send(page, name);
  await expect(page.locator(".topbar-thread")).toHaveText(name);
}

export function threadIn(list: Locator, name: string): Locator {
  return list.locator(".thread-row .sidebar-item", { has: list.page().getByText(name, { exact: true }) });
}

export async function openProjects(page: Page): Promise<void> {
  await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
}

export async function createProject(page: Page, name: string): Promise<void> {
  await openProjects(page);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

export async function send(page: Page, text: string): Promise<void> {
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(text);
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText(text.split("\n")[0]?.replace(/[*_`]/g, "") ?? text);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
}
