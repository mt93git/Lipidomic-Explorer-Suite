import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e/live",
  testMatch: "followup-staging.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 900_000,
  use: {
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    launchOptions: { executablePath: process.env.FOLLOWUP_CHROMIUM_PATH },
  },
});
