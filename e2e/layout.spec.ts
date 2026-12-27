// Layout checks jsdom cannot make: real text sizes, overlap and sideways
// scrolling.

import { expect, test, type Page } from "@playwright/test";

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

  for (const title of ["Cold cache", "Growing pains"] as const) {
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
  for (const title of ["Cold cache", "Growing pains"] as const) {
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

  // The widest capacity lines capacity.ts can make, written into the real
  // boxes: no run reaches them all (shedding is always 60% here), but a
  // scenario could. capacity.test.ts pins that they are the longest.
  for (const label of ["answers 99%, 99% warm", "sheds 100% of reads"]) {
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

test.describe("at desktop width (1280 × 800) the diagram stays put", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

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

    // Queued while paused, so the pending list and its hint show.
    await choicesPanel(page).getByRole("button", { name: "Restart the cache" }).click();
    await expect(choicesPanel(page).getByText(/applies at the next tick/)).toBeVisible();
    await expectDiagramAt(page, start, "with a choice pending");
    await step(page);

    await playUntil(page, 150);
    await expect(choicesPanel(page).getByRole("list", { name: "Choices made" }).getByRole("listitem")).toHaveCount(3);
    await expectDiagramAt(page, start, "after 150 ticks");
  });
});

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
