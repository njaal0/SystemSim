// Layout checks jsdom cannot make: real text sizes, overlap and sideways
// scrolling.

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  choicesPanel,
  choose,
  diagram,
  diagramOverlaps,
  diagramScroll,
  openScenario,
  playUntil,
  runTo,
  setNodeText,
  step,
  textOutsideOwnBox,
} from "./helpers.ts";

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, `page is ${String(scrollWidth)} px wide in a ${String(innerWidth)} px window`).toBeLessThanOrEqual(
    innerWidth,
  );
}

async function expectNoOverlap(page: Page): Promise<void> {
  expect(await diagramOverlaps(page)).toEqual([]);
}

test.describe("at phone width (375 × 800)", () => {
  test.use({ viewport: { width: 375, height: 800 } });

  for (const title of ["Cold cache", "Growing pains", "Ticket release", "Retry storm"] as const) {
    test(`${title} does not scroll sideways`, async ({ page }) => {
      await page.goto("/");
      await openScenario(page, title);
      await expect(diagram(page)).toBeVisible();
      await expectNoSidewaysScroll(page);

      await playUntil(page, 15);
      await expectNoSidewaysScroll(page);
    });
  }

  test("the assumptions page does not scroll sideways", async ({ page }) => {
    await page.goto("/#assumptions");
    await expect(page.getByRole("heading", { level: 2, name: "Assumptions and limits" })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });
});

test.describe("diagram text stays legible on a phone", () => {
  test.use({ viewport: { width: 375, height: 800 } });

  test("the diagram scrolls in its panel instead of shrinking below 85%", async ({ page }) => {
    await page.goto("/");
    const size = await diagram(page).evaluate((svg) => ({
      width: svg.getBoundingClientRect().width,
      natural: Number(svg.getAttribute("viewBox")?.split(" ")[2]),
    }));
    // MIN_SCALE in ArchitectureDiagram.tsx: 13 px text stays at 11 px or more.
    expect(size.width).toBeGreaterThanOrEqual(Math.floor(size.natural * 0.85));
  });
});

test.describe("diagram labels do not overlap", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("Cold cache, before and after the cache fails", async ({ page }) => {
    await expectNoOverlap(page);
    await step(page, 3);
    await expectNoOverlap(page);
    // The cache fails at about tick 60; retries add a second label on edges.
    await playUntil(page, 75);
    await expectNoOverlap(page);
  });

  test("Cold cache with a read replica", async ({ page }) => {
    await choose(page, "Add a read replica");
    // Without this the checks would pass on a diagram with no replica.
    await expect(diagram(page).getByText(/^reads only/)).not.toHaveCount(0);
    await expectNoOverlap(page);
    await playUntil(page, 75);
    await expectNoOverlap(page);
  });

  // The sloping edges of a fan (cache to database and replica) run under
  // their labels. A halo in the panel's colour keeps the letters readable.
  test("edge labels have a halo in the panel's colour", async ({ page }) => {
    await choose(page, "Add a read replica");
    const labels = diagram(page).locator(".diagram-edge text");
    await expect(labels).not.toHaveCount(0);
    const styles = await labels.evaluateAll((elements) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--colour-surface)";
      document.body.append(probe);
      const surface = getComputedStyle(probe).color;
      probe.remove();
      return elements.map((element) => {
        const style = getComputedStyle(element);
        return {
          text: element.textContent,
          paintOrder: style.paintOrder,
          strokeIsSurface: style.stroke === surface,
          strokeWidth: Number.parseFloat(style.strokeWidth),
        };
      });
    });
    for (const style of styles) {
      expect(style, String(style.text)).toMatchObject({ paintOrder: "stroke", strokeIsSurface: true });
      expect(style.strokeWidth, String(style.text)).toBeGreaterThanOrEqual(3);
    }
  });

  test("Growing pains", async ({ page }) => {
    await openScenario(page, "Growing pains");
    await expectNoOverlap(page);
    await step(page, 3);
    await expectNoOverlap(page);
  });

  test("Growing pains with a read replica, then a cache", async ({ page }) => {
    await openScenario(page, "Growing pains");
    await choose(page, "Add a read replica");
    await expect(diagram(page).getByText(/^reads only/)).not.toHaveCount(0);
    await expectNoOverlap(page);
    await choose(page, "Add a cache");
    await expect(diagram(page).getByText("Cache", { exact: true })).toBeVisible();
    await expectNoOverlap(page);
    await playUntil(page, 30);
    await expectNoOverlap(page);
  });
});

test.describe("node text stays inside its own box", () => {
  for (const title of ["Cold cache", "Growing pains", "Ticket release", "Retry storm"] as const) {
    test(`${title} after a few ticks`, async ({ page }) => {
      await page.goto("/");
      await openScenario(page, title);
      await step(page, 3);
      expect(await textOutsideOwnBox(page)).toEqual([]);
    });
  }

  // While the cache warms up again after it returns (about ticks 140 to
  // 200), its capacity line is at its longest, 21 characters, e.g.
  // "answers 32%, 44% warm" at tick 160. Before the node width was derived
  // from that limit (layout.ts), it ran past the box's right border.
  test("Cold cache while the cache warms up again (tick 160)", async ({ page }) => {
    await page.goto("/");
    await runTo(page, 160);
    await expect(diagram(page).getByText(/^answers \d\d%, \d\d% warm$/)).toBeVisible();
    expect(await textOutsideOwnBox(page)).toEqual([]);
  });

  test("Cold cache while the load balancer sheds browsing", async ({ page }) => {
    await page.goto("/");
    await choose(page, "Turn away some browsing");
    await expect(diagram(page).getByText("sheds 60% of reads")).toBeVisible();
    expect(await textOutsideOwnBox(page)).toEqual([]);
  });

  // The widest capacity lines the choices can lead to (at most 64 cores), written into the real
  // boxes: no run reaches them all (shedding is always 60% here), but a
  // scenario could. capacity.test.ts pins that they are the longest.
  for (const label of ["answers 99%, 99% warm", "sheds 100% of reads", "64 cores, 100% wasted"]) {
    test(`the widest capacity line, "${label}", fits in every box`, async ({ page }) => {
      await page.goto("/");
      await choose(page, "Turn away some browsing");
      const written = await setNodeText(page, "capacity", label);
      expect(written).toEqual(["lb", "app", "cache", "db"]);
      expect(await textOutsideOwnBox(page)).toEqual([]);
    });
  }
});

test.describe("at desktop width (1280 × 800) the diagram does not scroll", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  async function expectNoInnerScroll(page: Page): Promise<void> {
    const scroll = await diagramScroll(page);
    for (const box of [scroll.panel, scroll.wrapper]) {
      expect(box.scrollWidth, `${box.name} scrolls: ${JSON.stringify(scroll)}`).toBeLessThanOrEqual(box.clientWidth);
    }
  }

  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("Cold cache, with and without a read replica", async ({ page }) => {
    await expectNoInnerScroll(page);
    await step(page, 3);
    await expectNoInnerScroll(page);
    await choose(page, "Add a read replica");
    await expectNoInnerScroll(page);
  });

  test("Growing pains, with a read replica, then a cache", async ({ page }) => {
    await openScenario(page, "Growing pains");
    await expectNoInnerScroll(page);
    await choose(page, "Add a read replica");
    await expectNoInnerScroll(page);
    await choose(page, "Add a cache");
    await expectNoInnerScroll(page);
  });
});

/** The four speed buttons sit on one row: the segmented control does not wrap. */
async function expectSpeedsOnOneRow(page: Page): Promise<void> {
  const buttons = page.getByRole("group", { name: "Speed" }).getByRole("button");
  await expect(buttons).toHaveCount(4);
  const tops = await buttons.evaluateAll((elements) => elements.map((el) => el.getBoundingClientRect().top));
  expect(Math.max(...tops) - Math.min(...tops), `speed button tops: ${tops.join(", ")}`).toBeLessThanOrEqual(1);
}

/** The width in CSS pixels of each entry's message in the event log. */
async function eventTextWidths(page: Page): Promise<number[]> {
  return page
    .getByRole("region", { name: "Events" })
    .locator(".event-log__text")
    .evaluateAll((elements) => elements.map((el) => el.getBoundingClientRect().width));
}

// From 768 px the page used to switch to three columns, which left the event
// log's messages a few pixels wide and wrapped the speed control. Below
// 1024 px it is now one column; at 1024 px the log stacks its entries.
for (const viewport of [
  { width: 800, height: 900 },
  { width: 1024, height: 800 },
]) {
  test.describe(`at ${String(viewport.width)} × ${String(viewport.height)}`, () => {
    test.use({ viewport });

    test("no sideways scroll, a readable event log and the speeds on one row", async ({ page }) => {
      await page.goto("/");
      await expectNoSidewaysScroll(page);
      await expectSpeedsOnOneRow(page);

      // A choice and its notes, then the cache failing at about tick 60.
      await choose(page, "Add a read replica");
      await playUntil(page, 65);
      const events = page.getByRole("region", { name: "Events" });
      await expect(events.getByRole("listitem").filter({ hasText: "The cache server crashes" })).toBeVisible();

      const widths = await eventTextWidths(page);
      expect(widths.length).toBeGreaterThanOrEqual(3);
      expect(Math.min(...widths), `message widths: ${widths.map((w) => w.toFixed(0)).join(", ")}`).toBeGreaterThanOrEqual(
        120,
      );
      await expectNoSidewaysScroll(page);
      await expectSpeedsOnOneRow(page);
    });
  });
}

/**
 * The diagram panel's top edge from the top of the page, in CSS pixels.
 * Measured from the page rather than the window, because clicking a
 * button can scroll the window.
 */
async function diagramTop(page: Page): Promise<number> {
  return page
    .getByRole("region", { name: "Architecture" })
    .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
}

async function expectDiagramAt(page: Page, start: number, when: string): Promise<void> {
  const top = await diagramTop(page);
  expect(Math.abs(top - start), `diagram top ${top.toFixed(1)} px ${when}, ${start.toFixed(1)} px at tick 0`).toBeLessThanOrEqual(1);
}

test.describe("at desktop width (1280 × 800) the diagram stays put", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  // New events and choices made must not push the diagram down while the
  // visitor watches it.
  test("while Cold cache runs 150 ticks with three choices made", async ({ page }) => {
    await page.goto("/");
    const start = await diagramTop(page);

    await choose(page, "Add a read replica");
    await expectDiagramAt(page, start, "after the first choice");
    await choose(page, "Turn away some browsing");
    await playUntil(page, 75);
    await expectDiagramAt(page, start, "after the cache failed");

    // Queued while paused, so the pending list shows and the card says how to apply it.
    await choicesPanel(page).getByRole("button", { name: "Restart the cache" }).click();
    await expect(choicesPanel(page).getByText(/applies at the next tick/)).toBeVisible();
    await expectDiagramAt(page, start, "with a choice pending");
    await step(page);

    await playUntil(page, 150);
    await expect(choicesPanel(page).getByRole("list", { name: "Choices made" }).getByRole("listitem")).toHaveCount(3);
    await expectDiagramAt(page, start, "after 150 ticks");
  });
});

// The end of a run adds "Finished" and "Show run summary" to the toolbar.
// From 1024 px the toolbar stays on one row, so it keeps its height and the
// diagram does not move. Growing pains has the longest status line (600).
for (const viewport of [
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
]) {
  test.describe(`at ${String(viewport.width)} × ${String(viewport.height)} the diagram stays put`, () => {
    test.use({ viewport });

    for (const title of ["Cold cache", "Growing pains", "Ticket release", "Retry storm"] as const) {
      test(`when the ${title} run finishes`, async ({ page }) => {
        // Up to 600 ticks at 24 a second.
        test.setTimeout(90_000);
        await page.goto("/");
        await openScenario(page, title);
        const start = await diagramTop(page);
        const toolbar = page.getByRole("region", { name: "Playback" });
        const toolbarHeight = (await toolbar.boundingBox())?.height ?? Number.NaN;

        await page.getByRole("button", { name: "Speed 8×" }).click();
        await page.getByRole("button", { name: "Play" }).click();
        const summary = page.getByRole("dialog", { name: "Run summary" });
        await expect(summary).toBeVisible({ timeout: 60_000 });
        await page.keyboard.press("Escape");
        await expect(summary).toBeHidden();

        await expect(toolbar.getByText("Finished", { exact: true })).toBeVisible();
        const showSummary = toolbar.getByRole("button", { name: "Show run summary" });
        await expect(showSummary).toBeVisible();
        // One row: the last button is level with the first.
        const playTop = (await toolbar.getByRole("button", { name: "Play" }).boundingBox())?.y ?? Number.NaN;
        const summaryTop = (await showSummary.boundingBox())?.y ?? Number.NaN;
        expect(Math.abs(summaryTop - playTop), `"Show run summary" at ${summaryTop.toFixed(1)} px, Play at ${playTop.toFixed(1)} px`).toBeLessThanOrEqual(1);
        const finishedHeight = (await toolbar.boundingBox())?.height ?? Number.NaN;
        expect(Math.abs(finishedHeight - toolbarHeight), `toolbar ${finishedHeight.toFixed(1)} px tall, ${toolbarHeight.toFixed(1)} px at tick 0`).toBeLessThanOrEqual(1);
        await expectDiagramAt(page, start, "after the run finished");
      });
    }
  });
}

// The checks above expect empty lists, so they would also pass if the helpers
// found nothing at all. Break the diagram on purpose and see that they notice.
test.describe("the layout helpers report real problems", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await step(page);
  });

  test("text over another node's box, and two labels on top of each other", async ({ page }) => {
    await diagram(page).evaluate((svg) => {
      // Move the entry's box group onto its neighbour.
      const lb = svg.querySelector('[data-node-id="lb"]');
      lb?.setAttribute("transform", svg.querySelector('[data-node-id="app"]')?.getAttribute("transform") ?? "");
    });
    const problems = await diagramOverlaps(page);
    expect(problems.join("\n")).toMatch(/in lb \[.*overlaps node box app/);
    expect(problems.join("\n")).toMatch(/in lb \[.*overlaps ".*" in app/);
  });

  test("text too wide for its box", async ({ page }) => {
    await setNodeText(page, "capacity", "a line that is far too long for any node box");
    expect(await textOutsideOwnBox(page)).not.toEqual([]);
  });
});

test.describe("diagram size on a wide screen", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("is never drawn larger than its natural size, and is centred", async ({ page }) => {
    await page.goto("/");
    // Growing pains has fewer columns than Cold cache, so room to spare.
    await openScenario(page, "Growing pains");
    const size = await diagram(page).evaluate((svg) => {
      const own = svg.getBoundingClientRect();
      const outer = svg.parentElement?.getBoundingClientRect();
      return {
        width: own.width,
        natural: Number(svg.getAttribute("viewBox")?.split(" ")[2]),
        left: own.left - (outer?.left ?? 0),
        right: (outer?.right ?? 0) - own.right,
      };
    });
    expect(size.width).toBeLessThanOrEqual(size.natural + 0.5);
    expect(Math.abs(size.left - size.right)).toBeLessThanOrEqual(1);
  });
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test.describe(`the diagram in the first screen at ${String(viewport.width)} × ${String(viewport.height)}`, () => {
    test.use({ viewport });

    for (const title of ["Cold cache", "Growing pains", "Ticket release", "Retry storm"] as const) {
      test(`${title} shows the diagram without scrolling, and it fits its panel`, async ({ page }) => {
        await page.goto("/");
        await openScenario(page, title);
        await expect(diagram(page)).toBeVisible();
        expect(await page.evaluate(() => window.scrollY)).toBe(0);

        const panelTop = await page
          .getByRole("region", { name: "Architecture" })
          .evaluate((el) => el.getBoundingClientRect().top);
        expect(panelTop, `diagram panel top at ${panelTop.toFixed(1)} px`).toBeLessThan(viewport.height - 200);
        const svgTop = await diagram(page).evaluate((el) => el.getBoundingClientRect().top);
        expect(svgTop, `diagram top at ${svgTop.toFixed(1)} px`).toBeLessThan(viewport.height);

        const scroll = await diagramScroll(page);
        for (const box of [scroll.panel, scroll.wrapper]) {
          expect(box.scrollWidth, `${box.name} scrolls: ${JSON.stringify(scroll)}`).toBeLessThanOrEqual(box.clientWidth);
        }
        await expectNoSidewaysScroll(page);
      });
    }
  });
}

test.describe("the stat tiles", () => {
  const LABELS = ["p99 latency", "Error rate", "Throughput", "Monthly cost"] as const;

  /** One tile: its label, value and detail. */
  function tile(page: Page, label: (typeof LABELS)[number]): Locator {
    return page
      .getByRole("region", { name: "Latest tick" })
      .locator("dl > div")
      .filter({ has: page.getByRole("term").filter({ hasText: label }) });
  }

  /** The tile's value, the first of its two definitions. */
  function value(page: Page, label: (typeof LABELS)[number]): Locator {
    return tile(page, label).getByRole("definition").first();
  }

  test("show a dash before the first tick, values after, and p99 over the target after the crash", async ({ page }) => {
    await page.goto("/");
    for (const label of LABELS) await expect(value(page, label)).toHaveText("–");

    await step(page, 3);
    await expect(value(page, "p99 latency")).toHaveText(/^[\d,.]+ ms$/);
    await expect(value(page, "Error rate")).toHaveText(/^<?[\d,.]+ %$/);
    await expect(value(page, "Throughput")).toHaveText(/^[\d,.]+ rps$/);
    await expect(value(page, "Monthly cost")).toHaveText(/^\$[\d,.]+ a month$/);
    await expect(tile(page, "p99 latency")).toContainText("target 500 ms");
    await expect(tile(page, "p99 latency")).not.toContainText("over the");

    await runTo(page, 75);
    await expect(tile(page, "p99 latency")).toContainText("over the 500 ms target");
  });
});

test.describe("the intro", () => {
  test("is collapsed on load, opens with Read more, and keeps the assumptions link in view", async ({ page }) => {
    await page.goto("/");
    const intro = page.getByRole("region", { name: "About Cold cache" });
    const setting = intro.getByText(/^An online shop with 20,000 active users/);
    const link = intro.getByRole("link", { name: "What the model leaves out" });

    await expect(setting).toBeHidden();
    await expect(link).toBeVisible();

    await intro.getByText("Read more").click();
    await expect(setting).toBeVisible();
    await expect(link).toBeVisible();
  });
});

test.describe("the choices rail at 1280 × 800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("is to the right of the diagram, and its heading stays visible when it scrolls", async ({ page }) => {
    await page.goto("/");
    const rail = choicesPanel(page);
    const heading = rail.getByRole("heading", { level: 2, name: "Your choices" });
    const railBox = await rail.boundingBox();
    const diagramBox = await page.getByRole("region", { name: "Architecture" }).boundingBox();
    if (railBox === null || diagramBox === null) throw new Error("the rail or the diagram has no box");
    expect(railBox.x).toBeGreaterThanOrEqual(diagramBox.x + diagramBox.width);
    // Beside it, not merely further right: the two share their top edge.
    expect(Math.abs(railBox.y - diagramBox.y)).toBeLessThanOrEqual(1);

    // Two choices made, so the list at the bottom adds to the rail's content.
    await choose(page, "Add a read replica");
    await choose(page, "Turn away some browsing");

    await rail.scrollIntoViewIfNeeded();
    const scrolled = await rail.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    // Without this the test would pass on a rail with nothing to scroll.
    expect(scrolled, "the rail did not scroll").toBeGreaterThan(0);
    await expect(rail.getByRole("list", { name: "Choices made" }).getByRole("listitem").last()).toBeInViewport();
    await expect(heading).toBeInViewport({ ratio: 1 });
    // Stuck to the top of the rail (inside its 1 px border), above the content.
    const headingTop = await heading.evaluate((el) => el.getBoundingClientRect().top);
    const railTop = await rail.evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(headingTop - railTop)).toBeLessThanOrEqual(2);
    expect(
      await heading.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return document.elementFromPoint(box.left + 4, box.top + box.height / 2) === el;
      }),
      "something covers the heading",
    ).toBe(true);
  });

  test("sticks below the top of the window as the page scrolls, no taller than the window", async ({ page }) => {
    await page.goto("/");
    const rail = choicesPanel(page);
    // Half way down the page, between the diagram and the end of the graphs.
    await page.evaluate(() => {
      window.scrollTo(0, 500);
    });
    expect(await page.evaluate(() => window.scrollY)).toBe(500);

    const box = await rail.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return { top, bottom };
    });
    // 12 px (--space-3) below the top, and its bottom edge in the window.
    expect(box.top).toBeCloseTo(12, 0);
    expect(box.bottom).toBeLessThanOrEqual(800);
    await expect(rail.getByRole("button")).toHaveCount(6);
  });

  // WCAG 2.4.11: a focused control is not hidden under the sticky heading.
  test("keeps a focused choice clear of its sticky heading", async ({ page }) => {
    await page.goto("/");
    const rail = choicesPanel(page);
    const heading = rail.getByRole("heading", { level: 2, name: "Your choices" });
    await rail.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    // The first choice, now scrolled out of view above the heading.
    const first = rail.getByRole("button", { name: "Restart the cache" });
    await first.focus();
    const headingBottom = await heading.evaluate((el) => el.getBoundingClientRect().bottom);
    const buttonTop = await first.evaluate((el) => el.getBoundingClientRect().top);
    expect(buttonTop, `button top ${buttonTop.toFixed(1)}, heading bottom ${headingBottom.toFixed(1)}`).toBeGreaterThanOrEqual(
      headingBottom,
    );
  });
});

// The header's links and buttons are drawn in the order they are focused:
// row by row, left to right. Below 1024 px they used to be reordered, so the
// theme switch was drawn top right but focused last.
for (const width of [375, 800, 1024, 1280]) {
  test(`at ${String(width)} px the header's controls are drawn in focus order`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const boxes = await page
      .getByRole("banner")
      .locator("a, button")
      .evaluateAll((elements) =>
        elements.map((el) => {
          const { top, bottom, left } = el.getBoundingClientRect();
          return { name: el.getAttribute("aria-label") ?? el.textContent, top, bottom, left };
        }),
      );
    expect(boxes.map((box) => box.name)).toEqual([
      "Cold cache",
      "Growing pains",
      "Ticket release",
      "Retry storm",
      "Assumptions",
      "Source on GitHub",
      "Njål Nordal",
      "Dark theme",
    ]);
    for (let i = 1; i < boxes.length; i++) {
      const [before, after] = [boxes[i - 1], boxes[i]];
      if (before === undefined || after === undefined) continue;
      // On a later row (its middle below the previous one's bottom), or on the same row further right.
      const laterRow = (after.top + after.bottom) / 2 > before.bottom;
      expect(laterRow || after.left > before.left, `${String(after.name)} is drawn before ${String(before.name)}`).toBe(true);
    }
  });
}

// More scenarios than there are today, one with a long title: copies of a
// real button, so the header is known to cope before they are added.
for (const width of [375, 800, 1024, 1280, 1440]) {
  test(`at ${String(width)} px the scenario picker fits six scenarios`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const buttons = page.getByRole("region", { name: "Scenario", exact: true }).getByRole("button");
    await buttons.first().evaluate((button) => {
      const item = button.closest("li");
      const list = item?.parentElement;
      while (item && list && list.children.length < 6) {
        const copy = item.cloneNode(true) as HTMLElement;
        const copied = copy.querySelector("button");
        if (copied) copied.textContent = "Premature microservices";
        list.append(copy);
      }
    });
    await expect(buttons).toHaveCount(6);
    await expectNoSidewaysScroll(page);

    // No title runs out of its button, and no control covers another.
    const problems = await page
      .getByRole("banner")
      .locator("a, button")
      .evaluateAll((elements) => {
        const found: string[] = [];
        elements.forEach((el, i) => {
          if (el.tagName === "BUTTON" && el.scrollWidth > el.clientWidth) found.push(`${el.textContent} is cut off`);
          const a = el.getBoundingClientRect();
          for (const other of elements.slice(i + 1)) {
            const b = other.getBoundingClientRect();
            if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
              found.push(`${el.textContent} overlaps ${other.textContent}`);
            }
          }
        });
        return found;
      });
    expect(problems).toEqual([]);
  });
}
