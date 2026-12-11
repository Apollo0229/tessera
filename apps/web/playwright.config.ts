import { defineConfig, devices } from "@playwright/test";

// The tests load the built app (`npm run build`) from apps/web/dist through a
// route handler (see e2e/fixtures.ts), so no web server is needed.
// Locally you can use an installed browser instead of Playwright's Chromium:
//   PW_CHANNEL=msedge npm run e2e
const channel = process.env.PW_CHANNEL;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  ...(process.env.CI ? { workers: 2 } : {}),
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    ...(channel ? { channel } : {}),
    viewport: { width: 1440, height: 900 },
    baseURL: "http://tessera.test",
    trace: "retain-on-failure",
  },
});
