import { defineConfig, devices } from "@playwright/test";

// Browser tests (e2e/): what jsdom cannot check, such as layout, overlap and
// sideways scrolling. They run against the production build served by
// `vite preview`, in Chromium only.
//
// The server is always started fresh, so a test never runs against an old
// build: the command builds first, `reuseExistingServer` is off, and the
// port is not Vite's default preview port (4173), so a preview someone left
// running is not picked up. --strictPort makes a port already in use an
// error instead of a quiet move to the next port.

const PORT = 4174;
const inCi = process.env["CI"] !== undefined;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: inCi,
  retries: inCi ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: inCi ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && npm run preview -- --port ${String(PORT)} --strictPort`,
    url: `http://localhost:${String(PORT)}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
