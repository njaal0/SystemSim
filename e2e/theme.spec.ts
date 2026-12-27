// The colour theme in a real browser: dark on a first visit, the toggle,
// the choice surviving a reload, and no first paint in the wrong theme.
// Black-box: the colours are read from the page's own CSS custom
// properties, never copied from src/.

import { expect, test, type Page } from "@playwright/test";

import { diagram, openScenario, playUntil } from "./helpers.ts";

/** The key index.html's script and the app read. Part of the page's behaviour, so named here too. */
const STORAGE_KEY = "systemsim-theme";

interface ThemeState {
  /** `<html data-theme>`, or null when it is not set. */
  readonly dataTheme: string | null;
  readonly colorScheme: string;
  /** The body's computed background, as rgb(). */
  readonly bodyBackground: string;
  /** The active theme's --colour-background, resolved to rgb(). */
  readonly backgroundToken: string;
  /** The same token as written in the stylesheet, e.g. "#0b0f14". */
  readonly backgroundTokenRaw: string;
  readonly themeColor: string | null;
}

async function themeState(page: Page): Promise<ThemeState> {
  return page.evaluate(() => {
    const root = document.documentElement;
    // A probe resolves the custom property to the same rgb() form the body's background uses.
    const probe = document.createElement("span");
    probe.style.color = "var(--colour-background)";
    document.body.append(probe);
    const backgroundToken = getComputedStyle(probe).color;
    probe.remove();
    return {
      dataTheme: root.getAttribute("data-theme"),
      colorScheme: getComputedStyle(root).colorScheme,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      backgroundToken,
      backgroundTokenRaw: getComputedStyle(root).getPropertyValue("--colour-background").trim(),
      themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
    };
  });
}

/** The page is in the theme throughout: attribute, colour scheme, body colour and the browser's UI colour. */
async function expectTheme(page: Page, theme: "dark" | "light"): Promise<ThemeState> {
  const state = await themeState(page);
  if (theme === "dark") {
    // Dark is the default, so no attribute means dark.
    expect(state.dataTheme === null || state.dataTheme === "dark", `data-theme is ${String(state.dataTheme)}`).toBe(true);
  } else {
    expect(state.dataTheme).toBe("light");
  }
  expect(state.colorScheme).toBe(theme);
  expect(state.backgroundToken, "the background token did not resolve").not.toBe("");
  expect(state.bodyBackground).toBe(state.backgroundToken);
  expect(state.themeColor?.toLowerCase()).toBe(state.backgroundTokenRaw.toLowerCase());
  return state;
}

const toggle = (page: Page) => page.getByRole("button", { name: "Dark theme" });

test("a first visit opens dark", async ({ page }) => {
  await page.goto("/");
  await expect(diagram(page)).toBeVisible();
  await expectTheme(page, "dark");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
});

test("the toggle switches to light, a reload keeps it, and toggling back gives dark after a reload", async ({ page }) => {
  await page.goto("/");
  const dark = await expectTheme(page, "dark");

  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  const light = await expectTheme(page, "light");
  // Otherwise the checks above could pass with one palette for both.
  expect(light.bodyBackground).not.toBe(dark.bodyBackground);
  expect(light.themeColor).not.toBe(dark.themeColor);

  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expectTheme(page, "light");

  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await expectTheme(page, "dark");
  await page.reload();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await expectTheme(page, "dark");
});

test.describe("no first paint in the wrong theme", () => {
  // The app's script is a module, which runs before DOMContentLoaded, so
  // checking then would not show who set the theme. Blocking every script
  // file leaves only index.html's inline script: what it does is what the
  // first paint shows. The stylesheet is still loaded.
  async function openWithoutTheApp(page: Page): Promise<void> {
    await page.route("**/*.js", (route) => route.abort());
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("load");
    // The app never ran: React would have filled #root.
    expect(await page.locator("#root").innerHTML()).toBe("");
  }

  test("with light stored, the page is light before the app runs", async ({ page, context }) => {
    await context.addInitScript((key) => {
      localStorage.setItem(key, "light");
      // Records the theme as soon as <body> exists, before anything in it can be drawn.
      new MutationObserver((_, observer) => {
        if (document.body !== null) {
          (window as unknown as { themeAtBody: string | undefined }).themeAtBody = document.documentElement.dataset["theme"];
          observer.disconnect();
        }
      }).observe(document, { childList: true, subtree: true });
    }, STORAGE_KEY);

    await openWithoutTheApp(page);
    expect(await page.evaluate(() => (window as unknown as { themeAtBody: string | undefined }).themeAtBody)).toBe("light");
    await expectTheme(page, "light");
  });

  test("with nothing stored, the page is dark before the app runs", async ({ page }) => {
    await openWithoutTheApp(page);
    await expectTheme(page, "dark");
  });

  test("with something unknown stored, the page is dark", async ({ page, context }) => {
    await context.addInitScript((key) => {
      localStorage.setItem(key, "sepia");
    }, STORAGE_KEY);
    await openWithoutTheApp(page);
    await expectTheme(page, "dark");
  });
});

test.describe("the light theme at phone width (375 × 800)", () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test("does not scroll sideways", async ({ page, context }) => {
    await context.addInitScript((key) => {
      localStorage.setItem(key, "light");
    }, STORAGE_KEY);
    await page.goto("/");
    await openScenario(page, "Cold cache");
    await expectTheme(page, "light");
    await playUntil(page, 15);
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(scrollWidth, `page is ${String(scrollWidth)} px wide in a ${String(innerWidth)} px window`).toBeLessThanOrEqual(
      innerWidth,
    );
  });
});
