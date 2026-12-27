import { defineConfig, devices } from "@playwright/test";

// `npm run screenshots`: makes the README screenshots (docs/screenshots/) and
// the share image (public/og-image.png) from the production build. Kept apart
// from playwright.config.ts, so `npm run e2e` never runs it, and run by hand
// when the look changes, not in CI.
//
// Like the browser tests, it builds first and serves the build on its own
// port (not 4173 or the e2e port 4174), started fresh every time.

const PORT = 4175;

export default defineConfig({
  testDir: "scripts",
  testMatch: "screenshots.ts",
  // One worker, in order: the shots are files, not assertions to run in parallel.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // The run summary needs a full 300-tick run.
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    ...devices["Desktop Chrome"],
    // A fixed scale, so the images do not depend on the screen they are made
    // on. Pixels still only match on the same OS: the font stack is system-ui.
    deviceScaleFactor: 1,
    // The page ignores the system setting (dark unless light is stored); each
    // shot sets its own scheme to match the theme it shows.
    colorScheme: "dark",
  },
  webServer: {
    command: `npm run build && npm run preview -- --port ${String(PORT)} --strictPort`,
    url: `http://localhost:${String(PORT)}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
