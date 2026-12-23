import { defineConfig } from "@playwright/test";

const url = "http://localhost:4329";

export default defineConfig({
  testDir: "e2e",
  testIgnore: "staging/**",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  // PLAYWRIGHT_CHANNEL=chrome uses the installed Chrome instead of a download.
  use: { channel: process.env.PLAYWRIGHT_CHANNEL, baseURL: url, timezoneId: "UTC", trace: "retain-on-failure" },
  webServer: {
    command: "node --import tsx e2e/stack.ts",
    url: `${url}/api/ready`,
    timeout: 120_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
  },
});
