import { defineConfig } from "@playwright/test";

// STAGING_URL, STAGING_TEST_EMAIL and STAGING_TEST_PASSWORD: see infra/playbook/staging.md.
// No trace or screenshot is kept, because it would contain the sign-in.
export default defineConfig({
  testDir: "e2e/staging",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  use: { actionTimeout: 30_000, channel: process.env.PLAYWRIGHT_CHANNEL, baseURL: process.env.STAGING_URL, timezoneId: "UTC" },
});
