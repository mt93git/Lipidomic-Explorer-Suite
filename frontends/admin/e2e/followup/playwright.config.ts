import { defineConfig, devices } from "@playwright/test";

// Dedicated staging runner: no dev server, seed, teardown, or default live traffic.
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: "../../test-results/followup",
  use: {
    baseURL: process.env.FOLLOWUP_BASE_URL,
    storageState: process.env.FOLLOWUP_STORAGE_STATE || undefined,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
