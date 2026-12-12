import type { Page } from "@playwright/test";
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

export async function signIn(page: Page, path = "/workspace"): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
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

export async function openNewThreadDialog(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Find a thread or command/ }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("searchbox", { name: "Search commands" }).fill("New thread with settings");
  await palette.getByRole("option", { name: /^New thread with settings…/ }).click();
  await expect(palette).toBeHidden();
}

export async function createThread(page: Page, character: string, name: string): Promise<void> {
  await openNewThreadDialog(page);
  const dialog = page.getByRole("dialog", { name: `New thread with ${character}` });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".topbar-thread")).toHaveText(name);
}

export async function send(page: Page, text: string): Promise<void> {
  const box = page.getByLabel("Message", { exact: true });
  await box.fill(text);
  await box.press("Enter");
  await expect(page.locator("article.message.assistant").last()).toContainText(text.split("\n")[0]?.replace(/[*_`]/g, "") ?? text);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
}
