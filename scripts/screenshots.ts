// `npm run screenshots` (see playwright.screenshots.config.ts): drives the
// production build to fixed ticks and saves the README screenshots and the
// share image. Reruns show the same state at the same ticks: every shot stops
// at an exact tick, with animations off and a fixed device scale factor. The
// pixels match only on the same OS, because the font stack is system-ui.
//
// Black-box, like the browser tests: it uses e2e/helpers.ts and the page,
// never src/.

import path from "node:path";

import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { choose, diagram, openScenario, runTo } from "../e2e/helpers.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const screenshotsDir = path.join(repoRoot, "docs", "screenshots");
const publicDir = path.join(repoRoot, "public");

const DESKTOP = { width: 1280, height: 800 };
/** Below 80em the choices sit beside the event log, not in a rail beside the diagram. */
const NARROW_DESKTOP = { width: 1024, height: 768 };
const PHONE = { width: 375, height: 812 };

/** Cold cache: the cache crashes at tick 60, so by 75 the database is overloaded. */
const AFTER_CRASH = 75;

/** The key the page remembers the theme under (index.html's script reads it before the first paint). */
const THEME_STORAGE_KEY = "systemsim-theme";

type Theme = "dark" | "light";

function architecture(page: Page): Locator {
  return page.getByRole("region", { name: "Architecture" });
}

function metrics(page: Page): Locator {
  return page.getByRole("region", { name: "Metrics" });
}

function statTiles(page: Page): Locator {
  return page.getByRole("region", { name: "Latest tick" });
}

/** The contexts newPage opened in the current test, closed after it. */
const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
});

/**
 * A page of its own, so the device scale factor and the theme can differ
 * per shot. Dark is the page's default; for light, the choice is stored
 * before the page loads, as if the visitor had picked it on an earlier
 * visit.
 */
async function newPage(browser: Browser, viewport: { width: number; height: number }, deviceScaleFactor = 1, theme: Theme = "dark") {
  const context = await browser.newContext({ viewport, deviceScaleFactor, colorScheme: theme });
  contexts.push(context);
  if (theme === "light") {
    await context.addInitScript((key) => {
      localStorage.setItem(key, "light");
    }, THEME_STORAGE_KEY);
  }
  return context.newPage();
}

/** Opens the simulator and checks that it is in the theme asked for, so a shot never shows the wrong one. */
async function openApp(page: Page, theme: Theme = "dark"): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Dark theme" })).toHaveAttribute("aria-pressed", String(theme === "dark"));
}

/** Moves the mouse away, so no button shows a hover state and no graph shows its cursor. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
}

/** An element's box from the top left of the page, not the window. */
async function pageBox(locator: Locator): Promise<{ left: number; top: number; right: number; bottom: number }> {
  return locator.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { left: box.left + window.scrollX, top: box.top + window.scrollY, right: box.right + window.scrollX, bottom: box.bottom + window.scrollY };
  });
}

/**
 * Saves the part of the page from the top of `first` to the bottom of
 * `last`, and from the left of `first` to its right, with `margin` around
 * it. The margin is less than the gap between panels (12 px), so no edge of
 * a neighbouring panel shows.
 */
async function saveRegion(page: Page, first: Locator, last: Locator, file: string, margin = 8): Promise<void> {
  await settle(page);
  const from = await pageBox(first);
  const to = await pageBox(last);
  await page.screenshot({
    path: file,
    fullPage: true,
    animations: "disabled",
    caret: "hide",
    clip: { x: from.left - margin, y: from.top - margin, width: from.right - from.left + 2 * margin, height: to.bottom - from.top + 2 * margin },
  });
}

/**
 * The whole simulator at 1280 px, the README's first image: the top bar,
 * intro and toolbar, then the diagram with the choices rail beside it, the
 * stat tiles, the event log and the graphs. The full page rather than a
 * crop, because any crop above the graphs would cut the rail in half.
 */
test("Cold cache after the crash, desktop", async ({ browser }) => {
  const page = await newPage(browser, DESKTOP);
  await openApp(page);
  await runTo(page, AFTER_CRASH);
  await settle(page);
  await page.screenshot({
    path: path.join(screenshotsDir, "cold-cache-desktop.png"),
    fullPage: true,
    animations: "disabled",
    caret: "hide",
  });
});

/**
 * The light theme, to show the switch exists: at 1024 px the diagram runs
 * the full width with nothing beside it, so the page from the top bar (with
 * the theme switch) to the bottom of the diagram is a clean crop.
 */
test("Cold cache after the crash, light theme", async ({ browser }) => {
  const page = await newPage(browser, NARROW_DESKTOP, 1, "light");
  await openApp(page, "light");
  await runTo(page, AFTER_CRASH);
  await settle(page);
  const bottom = (await pageBox(architecture(page))).bottom;
  // The toolbar's buttons, focused by the playback steps, would show a ring.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.screenshot({
    path: path.join(screenshotsDir, "cold-cache-light.png"),
    fullPage: true,
    animations: "disabled",
    caret: "hide",
    // The diagram's panel and the main column's 12 px gap below it.
    clip: { x: 0, y: 0, width: NARROW_DESKTOP.width, height: bottom + 12 },
  });
});

/**
 * The left column at 1280 px, from the diagram to the end of the graphs,
 * without the rail: the diagram and the graphs after a choice.
 */
test("Growing pains with a cache, desktop", async ({ browser }) => {
  const page = await newPage(browser, DESKTOP);
  await openApp(page);
  await openScenario(page, "Growing pains");
  // Past tick 120 the database is overloaded; the cache brings it back.
  await runTo(page, 150);
  await choose(page, "Add a cache");
  await runTo(page, 300);
  await saveRegion(page, architecture(page), metrics(page), path.join(screenshotsDir, "growing-pains-desktop.png"));
});

test("the run summary after a Cold cache run with one choice", async ({ browser }) => {
  const page = await newPage(browser, DESKTOP);
  await openApp(page);
  await runTo(page, AFTER_CRASH);
  await choose(page, "Restart the cache");
  await page.getByRole("button", { name: "Speed 8×" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  const summary = page.getByRole("dialog", { name: "Run summary" });
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await settle(page);
  await page.screenshot({ path: path.join(screenshotsDir, "debrief.png"), animations: "disabled", caret: "hide" });
});

/**
 * The first screen on a phone, unscrolled: the top bar, the short intro,
 * the toolbar and the diagram, with the start of the choices below.
 */
test("Cold cache on a phone", async ({ browser }) => {
  const page = await newPage(browser, PHONE, 2);
  await openApp(page);
  await runTo(page, AFTER_CRASH);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  // The diagram must be on the first screen, or this is not the shot the README describes.
  const diagramBottom = await diagram(page).evaluate((svg) => svg.getBoundingClientRect().bottom);
  expect(diagramBottom, "the diagram's bottom edge on the phone's first screen").toBeLessThanOrEqual(PHONE.height);
  // The diagram scrolls sideways in its panel. A phone shows one whole box
  // and part of the arrows on each side, not two boxes, so the crashed cache
  // is centred, then nudged so the arrows' labels show in full too. Fails if
  // any box or label would be cut off at an edge, so the screenshot never
  // shows a sliver of one.
  const scrolled = await diagram(page).evaluate((svg) => {
    const scroller = svg.parentElement;
    if (scroller === null) return "the diagram has no scroll container";
    const view = scroller.getBoundingClientRect();
    /** Every node box and every label on an arrow, where they are now. */
    const parts = () => [
      // The box itself, not the load bar's track and fill (also rects in the node).
      ...[...scroller.querySelectorAll("[data-node-id] > .diagram-node__box")].map((el) => ({
        name: `the ${String(el.parentElement?.getAttribute("data-node-id"))} box`,
        rect: el.getBoundingClientRect(),
      })),
      ...[...scroller.querySelectorAll("[data-from] text")].map((el) => ({
        name: `the label "${String(el.textContent)}"`,
        rect: el.getBoundingClientRect(),
      })),
    ];
    const shown = () => parts().filter(({ rect }) => rect.right > view.left && rect.left < view.right);

    const cache = scroller.querySelector('[data-node-id="cache"] > .diagram-node__box')?.getBoundingClientRect();
    if (cache === undefined) return "no cache box in the diagram";
    scroller.scrollLeft += (cache.left + cache.right) / 2 - (view.left + view.right) / 2;

    // The smallest and largest further scroll that keep every part on screen
    // whole, then the middle of that range.
    const visible = shown();
    const least = Math.max(...visible.map(({ rect }) => rect.right - view.right));
    const most = Math.min(...visible.map(({ rect }) => rect.left - view.left));
    scroller.scrollLeft += (least + most) / 2;

    // scrollLeft snaps to whole pixels, so a part may overhang by a fraction
    // of one. That is inside the text's spacing, not its letters.
    const cut = shown().find(({ rect }) => rect.left < view.left - 1 || rect.right > view.right + 1);
    return cut === undefined ? "ok" : `${cut.name} is cut off at an edge`;
  });
  expect(scrolled).toBe("ok");
  await settle(page);
  await page.screenshot({ path: path.join(screenshotsDir, "phone.png"), animations: "disabled", caret: "hide" });
});

/**
 * The share image: a composition made for link previews, where the page
 * itself would be too small to read. It takes the real diagram and the stat
 * tiles from the app at tick 90 in the dark theme (shot at 2× for sharp
 * lines and text), then lays them out at 1200 × 630 under the name and
 * tagline, in the app's own colours and fonts.
 */
test("the share image, 1200 × 630", async ({ browser }) => {
  const app = await newPage(browser, DESKTOP, 2);
  await openApp(app);
  await runTo(app, 90);
  await settle(app);
  const diagramPng = await diagram(app).screenshot({ animations: "disabled" });
  const tilesPng = await statTiles(app).locator("dl").screenshot({ animations: "disabled" });
  const style = await app.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const token = (name: string) => root.getPropertyValue(name).trim();
    return {
      font: getComputedStyle(document.body).fontFamily,
      background: token("--colour-background"),
      surface: token("--colour-surface"),
      border: token("--colour-border"),
      text: token("--colour-text"),
      muted: token("--colour-text-muted"),
      accent: token("--colour-accent"),
    };
  });
  // An unknown custom property reads as "", which would quietly give a wrong
  // image. A renamed token fails here instead.
  for (const [name, value] of Object.entries(style)) {
    expect(value, `the share image's ${name} style`).not.toBe("");
  }

  const image = (png: Buffer, alt: string) => `<img alt="${alt}" src="data:image/png;base64,${png.toString("base64")}">`;
  const page = await newPage(browser, { width: 1200, height: 630 });
  await page.setContent(`<!doctype html>
    <style>
      * { box-sizing: border-box; margin: 0; }
      body {
        width: 1200px; height: 630px; padding: 40px 48px; overflow: hidden;
        display: flex; flex-direction: column; gap: 20px;
        background: ${style.background}; color: ${style.text}; font-family: ${style.font};
      }
      header { display: flex; align-items: baseline; gap: 24px; }
      h1 { display: flex; align-items: center; gap: 16px; font-size: 52px; letter-spacing: -0.02em; white-space: nowrap; }
      h1::before { content: ""; width: 30px; height: 30px; border-radius: 7px; background: ${style.accent}; }
      p { padding-left: 24px; border-left: 2px solid ${style.border}; font-size: 24px; line-height: 1.3; color: ${style.muted}; }
      .card { background: ${style.surface}; border: 1px solid ${style.border}; border-radius: 10px; padding: 14px 18px; }
      .label { display: block; margin-bottom: 8px; font-size: 15px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: ${style.muted}; }
      .diagram { flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .diagram img { flex: 1; min-height: 0; width: 100%; object-fit: contain; }
      .tiles img { display: block; width: 100%; }
    </style>
    <header>
      <h1>SystemSim</h1>
      <p>See how software systems behave under load, failure and growth.</p>
    </header>
    <div class="card diagram"><span class="label">Architecture</span>${image(diagramPng, "Architecture diagram")}</div>
    <div class="tiles">${image(tilesPng, "Latest tick: p99 latency, error rate, throughput and monthly cost")}</div>`);
  await page.screenshot({ path: path.join(publicDir, "og-image.png") });
});

test("the PNG favicon, 32 × 32", async ({ browser }) => {
  const page = await newPage(browser, { width: 32, height: 32 });
  await page.goto("/favicon.svg");
  await page.screenshot({ path: path.join(publicDir, "favicon-32.png"), omitBackground: true });
});
