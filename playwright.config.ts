import { defineConfig } from "@playwright/test";
import { settings } from "./lib/settings/env";

const { APP_URL } = settings();

/** The main paths in a real browser. The app, its worker and its services must be reachable at the addresses in `.env`. */
export default defineConfig({
  testDir: "e2e",
  outputDir: ".next/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 2,
  reporter: [["line"]],
  use: {
    baseURL: APP_URL,
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "light",
    screenshot: "off",
  },
  webServer: { command: "pnpm dev", url: `${APP_URL}/sign-in`, reuseExistingServer: true, timeout: 120_000 },
});
