import { expect, test } from "./fixtures.ts";
import { watchPage } from "./helpers.ts";

test("Chromium can install the page as an app: its manifest parses without errors and nothing stands in the way", async ({ page }) => {
  const finish = await watchPage(page);
  await page.goto("/workspace");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  const devtools = await page.context().newCDPSession(page);
  await expect.poll(async () => (await devtools.send("Page.getAppManifest")).url).toMatch(/\/assets\/manifest-[0-9a-f]{16}\.webmanifest$/);
  expect((await devtools.send("Page.getAppManifest")).errors).toEqual([]);
  expect(await devtools.send("Page.getInstallabilityErrors")).toEqual({ installabilityErrors: [] });
  await finish();
});
