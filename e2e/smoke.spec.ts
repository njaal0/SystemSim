// Smoke tests: the production build loads, plays and applies a choice in a
// real browser.
//
// To add with later step 5 tasks:
// - the debrief appears when a run finishes (task 3);
// - the assumptions page opens from the header and the intros, and going back
//   keeps the run (task 4).

import { expect, test } from "@playwright/test";

import { choose, currentTick, diagram, openScenario, playUntil } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("loads with the title and the Cold cache intro", async ({ page }) => {
  await expect(page).toHaveTitle("SystemSim");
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
