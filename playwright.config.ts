import { defineConfig } from "@playwright/test";

const ci = Boolean(process.env.CI);

/** Runs against the production build, with its own database and worker, on ports 8254, 8255 and 8257 to 8259. */
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 60_000,
  forbidOnly: ci,
  reporter: ci ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://localhost:8257",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    // Locally the installed Chrome is used, so nothing has to be downloaded. CI installs Chromium.
    ...(ci ? {} : { channel: "chrome" }),
  },
  webServer: {
    command: "npx tsx tests/e2e/server.ts",
    url: "http://localhost:8257/sign-in",
    timeout: 60_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
