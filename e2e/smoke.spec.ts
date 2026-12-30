// Smoke tests: the production build loads, plays, applies a choice, shows
// the run summary at the end, and opens the assumptions page and comes back
// to the same run, in a real browser.

import { expect, test } from "@playwright/test";

import { choose, currentTick, diagram, openScenario, playUntil, step } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("loads with the title and the Cold cache intro", async ({ page }) => {
  await expect(page).toHaveTitle("SystemSim: see how software systems behave under load");
  await expect(page.getByRole("heading", { level: 1, name: "SystemSim" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cold cache" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { level: 2, name: "About Cold cache" })).toBeVisible();
  await expect(page.getByText("0 of 300 ticks run")).toBeVisible();
});

test("playing advances the ticks and the diagram shows the Cold cache nodes", async ({ page }) => {
  await playUntil(page, 10);

  expect(await currentTick(page)).toBeGreaterThanOrEqual(10);
  const svg = diagram(page);
  for (const id of ["lb", "app", "cache", "db"]) {
    await expect(svg.locator(`[data-node-id="${id}"]`)).toBeVisible();
  }
  for (const type of ["Load balancer", "App servers", "Cache", "Database"]) {
    await expect(svg.getByText(type, { exact: true })).toBeVisible();
  }
  await expect(svg).toHaveAccessibleDescription(/rps arriving/);
});

test("in Growing pains, adding a cache puts a Cache node in the diagram", async ({ page }) => {
  await openScenario(page, "Growing pains");
  const svg = diagram(page);
  await expect(svg).not.toHaveAccessibleDescription(/, Cache:/);
  await expect(svg.getByText("Cache", { exact: true })).toHaveCount(0);

  await choose(page, "Add a cache");

  await expect(svg).toHaveAccessibleDescription(/, Cache:/);
  await expect(svg.getByText("Cache", { exact: true })).toBeVisible();
});

test("in Retry storm, the database wastes work after the slowdown, until automatic retries are stopped", async ({ page }) => {
  await openScenario(page, "Retry storm");
  const svg = diagram(page);
  await expect(svg.getByText("4 cores", { exact: true })).toBeVisible();

  // The slowdown ends at tick 80.
  await playUntil(page, 85);
  await expect(svg.getByText(/^4 cores, \d+% wasted$/)).toBeVisible();
  await expect(svg).toHaveAccessibleDescription(/spent on requests that had already timed out/);

  await choose(page, "Stop automatic retries");
  await step(page, 2);
  await expect(svg.getByText("4 cores", { exact: true })).toBeVisible();
  await expect(svg.getByText(/retries$/)).toHaveCount(0);
});

test("the run summary opens at the end of a fast run, closes with Escape and reopens", async ({ page }) => {
  // 300 ticks at 8× (24 ticks a second) take about 12.5 s, more than the default timeout allows for.
  test.setTimeout(60_000);
  await choose(page, "Add a read replica");

  await page.getByRole("button", { name: "Speed 8×" }).click();
  await page.getByRole("button", { name: "Play" }).click();

  const summary = page.getByRole("dialog", { name: "Run summary" });
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("300 of 300 ticks run")).toBeVisible();
  // Modal (showModal), not just open: jsdom cannot tell the two apart.
  expect(await summary.evaluate((dialog) => dialog.matches(":modal"))).toBe(true);
  await expect(summary.getByRole("columnheader")).toHaveText(["Your run", "No choices"]);
  await expect(summary.getByRole("rowheader")).toHaveText([
    "Failed requests",
    "Ticks over the 500 ms target",
    "Highest p99 latency",
    "Final monthly cost (illustrative)",
  ]);
  await expect(summary.getByRole("list", { name: "Choices you made" })).toContainText("Tick 0: Add a read replica");
  await expect(summary.getByRole("button", { name: "Close" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(summary).toBeHidden();
  const reopen = page.getByRole("button", { name: "Show run summary" });
  await expect(reopen).toBeFocused();

  await reopen.click();
  await expect(summary).toBeVisible();
  await summary.getByRole("button", { name: "Close" }).click();
  await expect(summary).toBeHidden();

  // Leaving for the assumptions page from the summary, and coming back by
  // the page's link and by the browser's back button: the summary stays
  // closed, and focus returns to "Show run summary".
  const assumptions = page.getByRole("heading", { level: 2, name: "Assumptions and limits" });
  for (const goBack of [
    () => page.getByRole("link", { name: "Back to the simulator" }).first().click(),
    () => page.goBack(),
  ]) {
    await reopen.click();
    await summary.getByRole("link", { name: "What the model leaves out" }).click();
    await expect(assumptions).toBeFocused();
    await goBack();
    await expect(reopen).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }

  // The browser's back and forward buttons while the summary is open: the
  // hash changes with no click on the dialog's link.
  await reopen.click();
  await expect(summary).toBeVisible();
  await page.goForward();
  await expect(assumptions).toBeVisible();
  await page.goBack();
  await expect(page.getByText("300 of 300 ticks run")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(reopen).toHaveCount(0);
});

test("the assumptions page opens from the header and the intro, and going back keeps the run", async ({ page }) => {
  await choose(page, "Add a read replica");
  await playUntil(page, 10);
  const tick = await currentTick(page);
  const heading = page.getByRole("heading", { level: 2, name: "Assumptions and limits" });

  await page.getByRole("navigation", { name: "About" }).getByRole("link", { name: "Assumptions" }).click();
  await expect(heading).toBeFocused();
  await expect(page).toHaveURL(/#assumptions$/);
  await expect(page).toHaveTitle("Assumptions · SystemSim");
  await expect(diagram(page)).toHaveCount(0);

  await page.getByRole("link", { name: "Back to the simulator" }).first().click();
  await expect(page.getByText(`${String(tick)} of 300 ticks run`)).toBeVisible();
  await expect(page).toHaveTitle("SystemSim: see how software systems behave under load");
  await expect(diagram(page).locator('[data-node-id="replica"]')).toBeVisible();

  // The intro's link, and the browser's back button.
  await page.getByRole("region", { name: "About Cold cache" }).getByRole("link", { name: "What the model leaves out" }).click();
  await expect(heading).toBeFocused();
  await page.goBack();
  await expect(page.getByText(`${String(tick)} of 300 ticks run`)).toBeVisible();
});
