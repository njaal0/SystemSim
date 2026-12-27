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

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 375, height: 812 };

/** Cold cache: the cache crashes at tick 60, so by 75 the database is overloaded. */
const AFTER_CRASH = 75;

function architecture(page: Page): Locator {
  return page.getByRole("region", { name: "Architecture" });
}

function metrics(page: Page): Locator {
  return page.getByRole("region", { name: "Metrics" });
}

/** The contexts newPage opened in the current test, closed after it. */
const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
});

/** A page of its own, so the device scale factor can differ per shot. */
async function newPage(browser: Browser, viewport: { width: number; height: number }, deviceScaleFactor = 1) {
  const context = await browser.newContext({ viewport, deviceScaleFactor, colorScheme: "light" });
  contexts.push(context);
  return context.newPage();
}

/** Moves the mouse away, so no button shows a hover state and no graph shows its cursor. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
}

/**
 * Saves the part of the page from the top of `first` to the bottom of
 * `last`, full width, with the page's margin around it. The page is laid out
 * in one column of panels at desktop width, so this crops to the panels that
 * matter without changing the page.
 */
async function savePanels(page: Page, first: Locator, last: Locator, file: string): Promise<void> {
  await settle(page);
  // Less than the gap between panels, so no edge of a neighbouring panel shows.
  const margin = 16;
  const top = await first.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const bottom = await last.evaluate((el) => el.getBoundingClientRect().bottom + window.scrollY);
  const width = page.viewportSize()?.width ?? DESKTOP.width;
  await page.screenshot({
    path: file,
    fullPage: true,
    animations: "disabled",
    caret: "hide",
    clip: { x: 0, y: top - margin, width, height: bottom - top + 2 * margin },
  });
}

test("Cold cache after the crash, desktop", async ({ browser }) => {
  const page = await newPage(browser, DESKTOP);
  await page.goto("/");
  await runTo(page, AFTER_CRASH);
  await savePanels(page, architecture(page), metrics(page), path.join(screenshotsDir, "cold-cache-desktop.png"));
});

test("Growing pains with a cache, desktop", async ({ browser }) => {
  const page = await newPage(browser, DESKTOP);
  await page.goto("/");
  await openScenario(page, "Growing pains");
  // Past tick 120 the database is overloaded; the cache brings it back.
  await runTo(page, 150);
  await choose(page, "Add a cache");
  await runTo(page, 300);
  await savePanels(page, architecture(page), metrics(page), path.join(screenshotsDir, "growing-pains-desktop.png"));
});

test("the run summary after a Cold cache run with one choice", async ({ browser }) => {
  const page = await newPage(browser, DESKTOP);
  await page.goto("/");
  await runTo(page, AFTER_CRASH);
  await choose(page, "Restart the cache");
  await page.getByRole("button", { name: "Speed 8×" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  const summary = page.getByRole("dialog", { name: "Run summary" });
  await expect(summary).toBeVisible({ timeout: 30_000 });
  await settle(page);
  await page.screenshot({ path: path.join(screenshotsDir, "debrief.png"), animations: "disabled", caret: "hide" });
});

test("Cold cache on a phone", async ({ browser }) => {
  const page = await newPage(browser, PHONE, 2);
  await page.goto("/");
  await runTo(page, AFTER_CRASH);
  // The controls at the top of the screen, with the diagram right below them.
  // The 4 px above the Playback panel stay inside the gap between panels and
  // clear of the shadow of the panel above, which reaches about 10 px down.
  await page.getByRole("region", { name: "Playback" }).evaluate((el) => {
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 4);
  });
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
      ...[...scroller.querySelectorAll("[data-node-id] > rect")].map((el) => ({
        name: `the ${String(el.parentElement?.getAttribute("data-node-id"))} box`,
        rect: el.getBoundingClientRect(),
      })),
      ...[...scroller.querySelectorAll("[data-from] text")].map((el) => ({
        name: `the label "${String(el.textContent)}"`,
        rect: el.getBoundingClientRect(),
      })),
    ];
    const shown = () => parts().filter(({ rect }) => rect.right > view.left && rect.left < view.right);

    const cache = scroller.querySelector('[data-node-id="cache"] > rect')?.getBoundingClientRect();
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
 * itself would be too small to read. It takes the real diagram and the
 * latency and error graphs from the app at tick 90 (shot at 2× for sharp
 * lines), then lays them out at 1200 × 630 under the name and tagline, in the
 * app's own colours and font.
 */
test("the share image, 1200 × 630", async ({ browser }) => {
  const app = await newPage(browser, DESKTOP, 2);
  await app.goto("/");
  await runTo(app, 90);
  await settle(app);
  const diagramPng = await diagram(app).screenshot({ animations: "disabled" });
  /** A graph's plot and axes, without its legend and caption. */
  const plot = (title: string) =>
    metrics(app).getByRole("figure").filter({ hasText: title }).locator(".u-wrap").screenshot({ animations: "disabled" });
  const latencyPng = await plot("End-to-end latency");
  const errorsPng = await plot("Error rate");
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
        width: 1200px; height: 630px; padding: 48px 56px; overflow: hidden;
        display: flex; flex-direction: column; gap: 24px;
        background: ${style.background}; color: ${style.text}; font-family: ${style.font};
      }
      h1 { display: flex; align-items: center; gap: 18px; font-size: 60px; letter-spacing: -0.02em; }
      h1::before { content: ""; width: 36px; height: 36px; border-radius: 8px; background: ${style.accent}; }
      p { margin-top: 6px; font-size: 28px; color: ${style.muted}; }
      .card { background: ${style.surface}; border: 1px solid ${style.border}; border-radius: 12px; padding: 16px 20px; }
      .row { flex: 1; min-height: 0; display: flex; gap: 24px; }
      .row .card { display: flex; flex-direction: column; gap: 8px; }
      .label { font-size: 18px; font-weight: 600; }
      img { display: block; max-width: 100%; min-height: 0; object-fit: contain; object-position: left; }
      .diagram img { width: 100%; }
      .row .card { flex: 1; }
      .row img { flex: 1; }
    </style>
    <header>
      <h1>SystemSim</h1>
      <p>See how software systems behave under load, failure and growth.</p>
    </header>
    <div class="card diagram">${image(diagramPng, "Architecture diagram")}</div>
    <div class="row">
      <div class="card"><span class="label">End-to-end latency</span>${image(latencyPng, "Latency graph")}</div>
      <div class="card"><span class="label">Error rate</span>${image(errorsPng, "Error rate graph")}</div>
    </div>`);
  await page.screenshot({ path: path.join(publicDir, "og-image.png") });
});

test("the PNG favicon, 32 × 32", async ({ browser }) => {
  const page = await newPage(browser, { width: 32, height: 32 });
  await page.goto("/favicon.svg");
  await page.screenshot({ path: path.join(publicDir, "favicon-32.png"), omitBackground: true });
});
