// Shared steps for the browser tests. Black-box: everything goes through
// what a visitor sees (roles, names and text), never through src/.

import { expect, type Locator, type Page } from "@playwright/test";

export function diagram(page: Page): Locator {
  return page.getByRole("img", { name: "Architecture diagram" });
}

export function choicesPanel(page: Page): Locator {
  return page.getByRole("region", { name: "Your choices" });
}

/** The tick the status line reports, from "12 of 300 ticks run". */
export async function currentTick(page: Page): Promise<number> {
  const text = await page.getByText(/\d+ of \d+ ticks run/).textContent();
  const match = /(\d+) of \d+ ticks run/.exec(text ?? "");
  if (match?.[1] === undefined) throw new Error(`no tick count in "${text ?? ""}"`);
  return Number(match[1]);
}

export async function openScenario(page: Page, title: "Cold cache" | "Growing pains" | "Ticket release" | "Retry storm"): Promise<void> {
  await page.getByRole("button", { name: title }).click();
  await expect(page.getByRole("heading", { level: 2, name: `About ${title}` })).toBeVisible();
}

export async function step(page: Page, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    const before = await currentTick(page);
    await page.getByRole("button", { name: "Step one tick" }).click();
    await expect(page.getByText(new RegExp(`^${String(before + 1)} of \\d+ ticks run`))).toBeVisible();
  }
}

/** Plays at 8× until at least `tick` ticks have run, then pauses. May overshoot by a few ticks. */
export async function playUntil(page: Page, tick: number): Promise<void> {
  await page.getByRole("button", { name: "Speed 8×" }).click();
  await page.getByRole("button", { name: "Play" }).click();
  // A fixed, short interval: the default grows to 1 s, which at 8× is 24 ticks.
  await expect.poll(() => currentTick(page), { timeout: 20_000, intervals: [100] }).toBeGreaterThanOrEqual(tick);
  await page.getByRole("button", { name: "Pause" }).click();
}

/** Plays to a few ticks short of `tick`, then steps, so the run stops exactly at `tick`. */
export async function runTo(page: Page, tick: number): Promise<void> {
  await playUntil(page, tick - 24);
  await step(page, tick - (await currentTick(page)));
  expect(await currentTick(page), "playback overshot the tick asked for").toBe(tick);
}

/** Queues a choice and steps one tick, so it applies (choices apply at the start of the next tick). */
export async function choose(page: Page, label: string): Promise<void> {
  await choicesPanel(page).getByRole("button", { name: label }).click();
  await step(page);
}

interface Box {
  readonly label: string;
  /** The node id the element belongs to, or undefined for an edge label. */
  readonly owner: string | undefined;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface DiagramBoxes {
  readonly nodeBoxes: readonly Box[];
  /** Node text and edge labels. */
  readonly labels: readonly Box[];
}

/** The screen-pixel bounding boxes of the diagram's node boxes and text labels. */
async function diagramBoxes(page: Page): Promise<DiagramBoxes> {
  const svg = diagram(page);
  await expect(svg).toBeVisible();
  return svg.evaluate((element) => {
    const toBox = (el: Element, label: string, owner: string | undefined) => {
      const r = el.getBoundingClientRect();
      return { label, owner, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const nodeBoxes = [...element.querySelectorAll("[data-node-id]")].flatMap((node) => {
      const id = node.getAttribute("data-node-id") ?? "";
      const rect = node.querySelector(".diagram-node__box");
      return rect === null ? [] : [toBox(rect, `node box ${id}`, id)];
    });
    const nodeTexts = [...element.querySelectorAll("[data-node-id] text")].map((text) => {
      const id = text.closest("[data-node-id]")?.getAttribute("data-node-id") ?? "";
      return toBox(text, `"${text.textContent}" in ${id}`, id);
    });
    const edgeTexts = [...element.querySelectorAll(".diagram-edge text")].map((text) => {
      const edge = text.closest(".diagram-edge");
      const name = `${edge?.getAttribute("data-from") ?? "?"}->${edge?.getAttribute("data-to") ?? "?"}`;
      return toBox(text, `"${text.textContent}" on ${name}`, undefined);
    });
    return { nodeBoxes, labels: [...nodeTexts, ...edgeTexts] };
  });
}

/** Sub-pixel rounding at box edges is not an overlap. */
const TOLERANCE = 0.5;

function overlaps(a: Box, b: Box): boolean {
  return (
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > TOLERANCE &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > TOLERANCE
  );
}

function describeBox(b: Box): string {
  return `${b.label} [${b.left.toFixed(1)}, ${b.top.toFixed(1)} → ${b.right.toFixed(1)}, ${b.bottom.toFixed(1)}]`;
}

/**
 * Every overlap in the diagram, as readable strings with the numbers in
 * screen pixels: a text label (node text or edge label) over a node box it
 * does not belong to, or two text labels over each other (unless both are
 * lines of the same node). An empty list
 * means the layout is clean.
 */
export async function diagramOverlaps(page: Page): Promise<string[]> {
  const { nodeBoxes, labels } = await diagramBoxes(page);
  const problems: string[] = [];
  for (const label of labels) {
    for (const box of nodeBoxes) {
      if (label.owner !== box.owner && overlaps(label, box)) {
        problems.push(`${describeBox(label)} overlaps ${describeBox(box)}`);
      }
    }
  }
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const a = labels[i];
      const b = labels[j];
      // Lines of text in the same node may touch, depending on the font's
      // metrics; textOutsideOwnBox covers text inside its own node.
      const sameNode = a?.owner !== undefined && a.owner === b?.owner;
      if (a !== undefined && b !== undefined && !sameNode && overlaps(a, b)) {
        problems.push(`${describeBox(a)} overlaps ${describeBox(b)}`);
      }
    }
  }
  return problems;
}

/** Every line of node text that sticks out of its own node box, with the numbers in screen pixels. */
export async function textOutsideOwnBox(page: Page): Promise<string[]> {
  const { nodeBoxes, labels } = await diagramBoxes(page);
  const problems: string[] = [];
  for (const label of labels) {
    const own = label.owner === undefined ? undefined : nodeBoxes.find((box) => box.owner === label.owner);
    if (
      own !== undefined &&
      (label.left < own.left - TOLERANCE ||
        label.right > own.right + TOLERANCE ||
        label.top < own.top - TOLERANCE ||
        label.bottom > own.bottom + TOLERANCE)
    ) {
      problems.push(`${describeBox(label)} sticks out of ${describeBox(own)}`);
    }
  }
  return problems;
}

/**
 * Replaces one line of every node's text with `text`, e.g. to check that the
 * widest possible label fits, and returns the ids of the nodes changed (a
 * node without that line is left alone). The diagram redraws on the next
 * tick, so call this while paused.
 */
export async function setNodeText(page: Page, line: "capacity", text: string): Promise<string[]> {
  return diagram(page).evaluate(
    (element, { selector, text }) =>
      [...element.querySelectorAll(`[data-node-id] ${selector}`)].map((el) => {
        el.textContent = text;
        return el.closest("[data-node-id]")?.getAttribute("data-node-id") ?? "";
      }),
    { selector: `.diagram-node__${line}`, text },
  );
}

interface ScrollBox {
  readonly name: string;
  readonly scrollWidth: number;
  readonly clientWidth: number;
}

/**
 * The scroll and visible widths of the diagram's panel and of the element
 * that wraps the SVG (which scrolls when the SVG's minimum width is more
 * than the panel holds), plus the SVG's drawn width, in CSS pixels.
 */
export async function diagramScroll(page: Page): Promise<{ panel: ScrollBox; wrapper: ScrollBox; svgWidth: number }> {
  const panel = page.getByRole("region", { name: "Architecture" });
  const { scrollWidth, clientWidth } = await panel.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  const inner = await diagram(page).evaluate((svg) => {
    const wrapper = svg.parentElement;
    return {
      scrollWidth: wrapper?.scrollWidth ?? 0,
      clientWidth: wrapper?.clientWidth ?? 0,
      svgWidth: svg.getBoundingClientRect().width,
    };
  });
  return {
    panel: { name: "the diagram panel", scrollWidth, clientWidth },
    wrapper: { name: "the diagram's wrapper", scrollWidth: inner.scrollWidth, clientWidth: inner.clientWidth },
    svgWidth: inner.svgWidth,
  };
}
