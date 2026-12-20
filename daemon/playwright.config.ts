import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser", testMatch: "**/*.e2e.ts", fullyParallel: true, workers: 2, globalSetup: "./tests/browser/generate.ts",
  timeout: 45_000, expect: { timeout: 8000 },
  outputDir: "../out/issue-214/playwright", reporter: "list",
  use: { actionTimeout: 8000, headless: true, viewport: { width: 1440, height: 1000 }, trace: "retain-on-failure", screenshot: "only-on-failure" },
});
