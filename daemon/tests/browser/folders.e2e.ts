import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { createCharacter, createProject, signIn, watchPage } from "./helpers.ts";

async function moveToFolder(page: Page, project: string, folder: string): Promise<void> {
  await page.locator(".sidebar-list .project-row", { hasText: project }).hover();
  await page.getByRole("button", { name: `Options for ${project}`, exact: true }).click();
  await page.getByRole("menuitem", { name: /^Move to (another )?folder…$/ }).click();
  const dialog = page.getByRole("dialog", { name: `Move ${project}` });
  await dialog.getByLabel("Folder").fill(folder);
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("projects are filed into folders from the sidebar, a folder is shut until opened, and stays open after a reload", async ({ page }) => {
  const finish = await watchPage(page);
  await signIn(page);
  await createCharacter(page, "wren");
  for (const name of ["Saltmarsh", "Cyrodiil", "Homepage"]) await createProject(page, name);
  const list = page.locator(".sidebar-list");
  await moveToFolder(page, "Saltmarsh", "rp");
  await moveToFolder(page, "Cyrodiil", "RP");
  const folder = list.locator(".folder-item", { hasText: "rp" });
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await expect(list.locator(".folder-item")).toHaveCount(1);
  await expect(list.locator(".project-item")).toHaveText(["Homepage"]);
  await folder.click();
  await expect(list.locator(".project-item")).toHaveText(["Saltmarsh", "Cyrodiil", "Homepage"]);
  await expect(page.getByRole("heading", { name: "Homepage", level: 1 })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(list.locator(".folder-item", { hasText: "rp" })).toHaveAttribute("aria-expanded", "true");
  await list.locator(".project-item", { hasText: "Saltmarsh" }).click();
  await expect(page.locator(".topbar-title")).toContainText("rp");
  await finish();
});
