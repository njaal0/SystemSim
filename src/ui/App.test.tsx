import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type uPlot from "uplot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App.tsx";
import { LATENCY_TARGET_MS, scenarios } from "../scenarios/index.ts";
import { formatHighestP99, formatMonthlyCost, formatTicksOverTarget } from "./debrief/format.ts";
import { rankingWordsIn } from "./debrief/rankingWords.ts";
import { summariseRun, type RunSummary } from "./debrief/summary.ts";
import { formatCount } from "./format.ts";
import { TIMER_INTERVAL_MS } from "./playback/index.ts";
import { currentStats, NO_VALUE } from "./stats/stats.ts";
import { runScenario } from "./testRuns.ts";
import { THEME_STORAGE_KEY, themes } from "./tokens.ts";
import { ASSUMPTIONS_HASH } from "./view.ts";

// jsdom has no canvas, so uPlot is replaced with a fake that draws nothing
// but records each chart (the same pattern as the chart tests).
const uPlotMock = vi.hoisted(() => {
  interface FakeChart {
    setData: ReturnType<typeof vi.fn>;
    setSize: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  }
  const instances: FakeChart[] = [];
  const constructor = Object.assign(
    vi.fn(function (this: FakeChart) {
      this.setData = vi.fn();
      this.setSize = vi.fn();
      this.destroy = vi.fn();
      instances.push(this);
    }),
    { pxRatio: 1 },
  );
  return { constructor, instances };
});

vi.mock("uplot", () => ({ default: uPlotMock.constructor }));

function button(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

function click(name: string | RegExp, times = 1): void {
  for (let i = 0; i < times; i++) fireEvent.click(button(name));
}

function eventLog(): HTMLElement {
  return screen.getByRole("region", { name: "Events" });
}

function choicesPanel(): HTMLElement {
  return screen.getByRole("region", { name: "Your choices" });
}

function choiceButton(name: string): HTMLElement {
  return within(choicesPanel()).getByRole("button", { name });
}

function choose(name: string): void {
  fireEvent.click(choiceButton(name));
}

/** The texts of a labelled list in the choices panel, or [] if it is not shown. */
function choiceList(name: "Pending" | "Choices made"): string[] {
  const list = within(choicesPanel()).queryByRole("list", { name });
  return list === null ? [] : within(list).getAllByRole("listitem").map((item) => item.textContent);
}

/** The event log's entries, oldest first, as "Tick n kind text". */
function logLines(): string[] {
  return within(eventLog())
    .queryAllByRole("listitem")
    .map((item) => [...item.children].map((child) => child.textContent).join(" "))
    .reverse();
}

/**
 * Whether the diagram shows the node as overloaded. The class (colour) and
 * the visible "overloaded" text must agree, so one call checks both ways.
 */
function isOverloadedNode(id: string): boolean {
  const node = diagramNode(id);
  const byClass = node.classList.contains("diagram-node--overloaded");
  const byText = (node.textContent ?? "").includes("overloaded");
  if (byClass !== byText) throw new Error(`node ${id}: overloaded class is ${String(byClass)}, text is ${String(byText)}`);
  return byClass;
}

/** Play/Pause, Step and Reset use aria-disabled so they keep focus. */
function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

/**
 * Matches the toolbar's status line when it reads e.g. "5 of 300 ticks run".
 * A function, not a string: the current tick is in a span of its own (it has
 * a fixed width), and a string only matches an element's own text.
 */
function ticksRun(run: number, total: number): (content: string, element: Element | null) => boolean {
  const text = `${String(run)} of ${String(total)} ticks run`;
  return (_, element) => element?.classList.contains("controls__status") === true && element.textContent === text;
}

function diagramNode(id: string): Element {
  const element = screen.getByRole("img", { name: "Architecture diagram" }).querySelector(`[data-node-id="${id}"]`);
  if (element === null) throw new Error(`node ${id} not rendered`);
  return element;
}

/** The capacity line on a diagram node, e.g. "4 servers". */
function capacityLine(id: string): string | null {
  return diagramNode(id).querySelector(".diagram-node__capacity")?.textContent ?? null;
}

/** Whether the diagram has drawn a node with this id. */
function hasDiagramNode(id: string): boolean {
  return screen.getByRole("img", { name: "Architecture diagram" }).querySelector(`[data-node-id="${id}"]`) !== null;
}

/** The x values (ticks) each chart was last given, at creation or by setData. */
function chartTicks(): unknown[][] {
  return uPlotMock.instances.map((instance, index) => {
    const lastSet = instance.setData.mock.calls.at(-1) as [uPlot.AlignedData] | undefined;
    const created = uPlotMock.constructor.mock.calls[index] as unknown as [uPlot.Options, uPlot.AlignedData];
    return [...(lastSet?.[0] ?? created[1])[0]];
  });
}

/**
 * Runs each chart's draw hooks on a fake canvas where x values map 1:1 to
 * pixels, and returns the x of every vertical marker line drawn.
 */
function markerLines(): number[][] {
  return uPlotMock.constructor.mock.calls.map((call) => {
    const [opts] = call as unknown as [uPlot.Options];
    const moveTo = vi.fn();
    const ctx = { save: vi.fn(), restore: vi.fn(), setLineDash: vi.fn(), beginPath: vi.fn(), moveTo, lineTo: vi.fn(), stroke: vi.fn() };
    const chart = { ctx, bbox: { left: 0, top: 0, width: 1000, height: 50 }, valToPos: (value: number) => value };
    for (const plugin of opts.plugins ?? []) {
      const draw = plugin.hooks.draw as ((chart: uPlot) => void) | undefined;
      draw?.(chart as unknown as uPlot);
    }
    return moveTo.mock.calls.map(([x]) => x as number);
  });
}

describe("App", () => {
  beforeEach(() => {
    uPlotMock.constructor.mockClear();
    uPlotMock.instances.length = 0;
    // Each test starts on the simulator. replaceState fires no hashchange,
    // so nothing from the previous test reacts to it.
    window.history.replaceState(null, "", "/");
    document.title = "SystemSim";
  });

  it("keeps the SystemSim heading and the tagline", () => {
    render(<App />);

    expect(screen.getByRole("heading", { level: 1, name: "SystemSim" })).toBeDefined();
    expect(screen.getByText("See how software systems behave under load, failure and growth.")).toBeDefined();
  });

  it("links to the source on GitHub and to njaalnordal.no", () => {
    render(<App />);

    expect(screen.getByRole("link", { name: "Source on GitHub" }).getAttribute("href")).toBe(
      "https://github.com/njaal0/SystemSim",
    );
    expect(screen.getByRole("link", { name: "Njål Nordal" }).getAttribute("href")).toBe("https://njaalnordal.no");
  });

  describe("theme", () => {
    beforeEach(() => {
      localStorage.clear();
      delete document.documentElement.dataset["theme"];
    });

    it("opens dark, and the header's toggle switches to light and back, remembered and passed to the graphs", () => {
      render(<App />);
      const toggle = within(screen.getByRole("banner")).getByRole("button", { name: "Dark theme" });
      expect(document.documentElement.dataset["theme"]).toBe("dark");
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(toggle.title).toBe("Switch to light theme");

      fireEvent.click(toggle);

      expect(document.documentElement.dataset["theme"]).toBe("light");
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      expect(toggle.title).toBe("Switch to dark theme");
      const latency = uPlotMock.constructor.mock.calls.at(-4) as unknown as [uPlot.Options];
      expect(latency[0].series[1]?.stroke).toBe(themes.light.accent);

      fireEvent.click(toggle);

      expect(document.documentElement.dataset["theme"]).toBe("dark");
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
    });

    it("starts in the remembered theme", () => {
      localStorage.setItem(THEME_STORAGE_KEY, "light");
      render(<App />);

      expect(document.documentElement.dataset["theme"]).toBe("light");
      expect(screen.getByRole("button", { name: "Dark theme", pressed: false })).toBeDefined();
    });
  });

  it("loads Cold cache on start at tick 0 and shows the panels", () => {
    render(<App />);

    expect(screen.getByText(ticksRun(0, 300))).toBeDefined();
    expect(button("Cold cache").getAttribute("aria-pressed")).toBe("true");
    expect(button("Growing pains").getAttribute("aria-pressed")).toBe("false");
    for (const name of ["Scenario", "About Cold cache", "Playback", "Your choices", "Architecture", "Events", "Metrics"]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeDefined();
    }
    expect(screen.getByRole("heading", { level: 3, name: "End-to-end latency" })).toBeDefined();
  });

  it("switching to Growing pains starts it at tick 0, and its intro gives the compressed time", () => {
    render(<App />);
    click("Step one tick", 5);
    expect(screen.getByText(ticksRun(5, 300))).toBeDefined();

    click("Growing pains");

    expect(screen.getByText(ticksRun(0, 600))).toBeDefined();
    // Under "Read more", and on the graphs' time axis (the next test), not in the toolbar.
    const intro = screen.getByRole("region", { name: "About Growing pains" });
    expect(within(intro).getByText(/600 ticks stand for about 6 months/)).toBeDefined();
    expect(button("Growing pains").getAttribute("aria-pressed")).toBe("true");
    expect(within(eventLog()).getByText("Incidents and your choices appear here, newest first.")).toBeDefined();
  });

  it("passes a compressed-time axis label to the graphs for Growing pains", () => {
    render(<App />);
    click("Growing pains");

    const lastChart = uPlotMock.constructor.mock.calls.at(-1) as unknown as [{ axes?: { label?: string }[] }];
    const labels = (lastChart[0].axes ?? []).map((axis) => axis.label);
    expect(labels).toContain("Ticks (600 = about 6 months)");
  });

  it("fills the toolbar's progress bar with the share of ticks run, hidden from screen readers", () => {
    render(<App />);
    const playback = screen.getByRole("region", { name: "Playback" });
    const bar = playback.querySelector(".controls__bar");
    const fill = () => playback.querySelector<HTMLElement>(".controls__bar-fill")?.style.width;
    expect(bar?.getAttribute("aria-hidden")).toBe("true");
    expect(fill()).toBe("0%");

    click("Step one tick", 75);

    expect(fill()).toBe("25%");
  });

  it("step advances one tick", () => {
    render(<App />);

    click("Step one tick");
    expect(screen.getByText(ticksRun(1, 300))).toBeDefined();

    click("Step one tick");
    expect(screen.getByText(ticksRun(2, 300))).toBeDefined();
  });

  describe("with fake timers", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function advance(ms: number): void {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    }

    it("play advances on the timer, and pause stops it", () => {
      render(<App />);

      click("Play");
      advance(1000);
      expect(screen.getByText(ticksRun(3, 300))).toBeDefined();
      expect(isDisabled(button("Step one tick"))).toBe(true);

      click("Pause");
      advance(5000);
      expect(screen.getByText(ticksRun(3, 300))).toBeDefined();
      expect(button("Play")).toBeDefined();
    });

    it("plays faster at a higher speed", () => {
      render(<App />);

      click("Speed 4×");
      click("Play");
      advance(TIMER_INTERVAL_MS);

      expect(screen.getByText(ticksRun(4, 300))).toBeDefined();
    });
  });

  it("reset returns to tick 0 and clears the event log", () => {
    render(<App />);
    expect(isDisabled(button("Reset"))).toBe(true);

    click("Step one tick", 70);
    click("Reset");

    expect(screen.getByText(ticksRun(0, 300))).toBeDefined();
    expect(within(eventLog()).getByText("Incidents and your choices appear here, newest first.")).toBeDefined();
    expect(isDisabled(button("Reset"))).toBe(true);
  });

  it("marks the active speed", () => {
    render(<App />);
    expect(button("Speed 1×").getAttribute("aria-pressed")).toBe("true");

    click("Speed 8×");

    expect(button("Speed 8×").getAttribute("aria-pressed")).toBe("true");
    for (const other of ["Speed 1×", "Speed 2×", "Speed 4×"]) {
      expect(button(other).getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("shows Cold cache's incident in the event log after tick 60", () => {
    render(<App />);
    click("Step one tick", 61);

    const log = eventLog();
    const entry = within(log).getByText("The cache server crashes").closest("li");
    expect(entry?.textContent).toContain("Tick 60");
    expect(entry?.textContent).toContain("incident");
    expect(log.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "Tick 60, incident: The cache server crashes",
    );
  });

  it("shows the latest tick on the diagram: after the cache crash the cache is down and the database overloaded", () => {
    render(<App />);
    expect(diagramNode("cache").classList.contains("diagram-node--up")).toBe(true);

    click("Step one tick", 61);

    expect(screen.getByText(ticksRun(61, 300))).toBeDefined();
    expect(diagramNode("cache").classList.contains("diagram-node--down")).toBe(true);
    expect(diagramNode("db").textContent).toContain("overloaded");
  });

  it("gives the graphs one point per tick run, and marks the incident after tick 60", () => {
    render(<App />);
    expect(uPlotMock.instances).toHaveLength(4);

    click("Step one tick", 3);
    expect(chartTicks()).toEqual(Array.from({ length: 4 }, () => [0, 1, 2]));
    expect(markerLines()).toEqual(Array.from({ length: 4 }, () => []));

    click("Step one tick", 58);
    const ticks = Array.from({ length: 61 }, (_, tick) => tick);
    expect(chartTicks()).toEqual(Array.from({ length: 4 }, () => ticks));
    // The cache crash at tick 60 is a marker line on every chart.
    expect(markerLines()).toEqual(Array.from({ length: 4 }, () => [60]));
    // Stepping only updates the charts; it never recreates them.
    expect(uPlotMock.constructor).toHaveBeenCalledTimes(4);
  });

  it("shows the finished message at the end and disables play and step", () => {
    render(<App />);
    click("Step one tick", 300);

    expect(screen.getByText("Finished")).toBeDefined();
    expect(screen.getByText(ticksRun(300, 300))).toBeDefined();
    expect(isDisabled(button("Play"))).toBe(true);
    expect(isDisabled(button("Step one tick"))).toBe(true);
    expect(isDisabled(button("Reset"))).toBe(false);
  });

  it("every scenario and playback control is a button with an accessible name", () => {
    render(<App />);

    const expected = {
      Scenario: ["Cold cache", "Growing pains", "Ticket release", "Retry storm"],
      Playback: ["Play", "Step one tick", "Reset", "Speed 1×", "Speed 2×", "Speed 4×", "Speed 8×"],
    };
    for (const [region, names] of Object.entries(expected)) {
      const panel = within(screen.getByRole("region", { name: region }));
      const buttons = panel.getAllByRole("button");
      expect(buttons.map((element) => element.tagName)).toEqual(names.map(() => "BUTTON"));
      // getByRole matches on the computed accessible name; the positions show
      // each name belongs to a different button, in order.
      const positions = names.map((name) => buttons.indexOf(panel.getByRole("button", { name })));
      expect(positions).toEqual(names.map((_, index) => index));
    }
  });

  it("every choice is a button named by its label, in scenario order", () => {
    render(<App />);
    const names = [
      "Restart the cache",
      "Turn away some browsing",
      "Stop turning away browsing",
      "Add a read replica",
      "Upgrade the database server",
      "Add an app server",
    ];

    const panel = within(choicesPanel());
    const buttons = panel.getAllByRole("button");
    expect(buttons.map((element) => element.tagName)).toEqual(names.map(() => "BUTTON"));
    const positions = names.map((name) => buttons.indexOf(panel.getByRole("button", { name })));
    expect(positions).toEqual(names.map((_, index) => index));
  });

  it("keeps focus on Reset after activating it, although Reset is then disabled", () => {
    render(<App />);
    click("Step one tick", 5);

    const reset = button("Reset");
    reset.focus();
    fireEvent.click(reset);

    expect(screen.getByText(ticksRun(0, 300))).toBeDefined();
    expect(isDisabled(reset)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(button("Reset"));
  });

  it("ignores activation of a disabled control", () => {
    render(<App />);

    click("Reset");
    click("Step one tick", 300);
    click("Step one tick");
    click("Play");

    expect(screen.getByText(ticksRun(300, 300))).toBeDefined();
  });

  it("announces the end of a run in a status region that is always present", () => {
    render(<App />);
    const status = within(screen.getByRole("region", { name: "Playback" })).getByRole("status");
    expect(status.textContent).toBe("");

    click("Step one tick", 300);

    expect(status.textContent).toBe("Finished");
  });

  it("clicking the scenario that is already loaded keeps the run", () => {
    render(<App />);
    click("Step one tick", 5);

    click("Cold cache");

    expect(screen.getByText(ticksRun(5, 300))).toBeDefined();
    expect(button("Cold cache").getAttribute("aria-pressed")).toBe("true");
  });

  describe("intro", () => {
    function introRegion(): HTMLElement {
      return screen.getByRole("region", { name: /^About / });
    }

    it("shows Cold cache's intro on start and Growing pains' after switching", () => {
      render(<App />);

      const intro = () => screen.getByRole("region", { name: /^About / });
      expect(within(intro()).getByRole("heading", { level: 2 }).textContent).toBe("About Cold cache");
      expect(intro().textContent).toMatch(/tick 60/);
      expect(intro().textContent).toMatch(/illustrative/);
      expect(within(intro()).getByText(/^When the cache fails, watch the database/).textContent).toMatch(
        /^What to watch: When the cache fails/,
      );

      click("Growing pains");

      expect(within(intro()).getByRole("heading", { level: 2 }).textContent).toBe("About Growing pains");
      expect(intro().textContent).toMatch(/twentyfold/);
      expect(intro().textContent).toMatch(/600 ticks stand for about 6 months/);
      expect(intro().textContent).not.toMatch(/tick 60/);
      expect(within(intro()).getByText(/^Watch the database’s utilisation/).textContent).toMatch(/^What to watch: /);
    });

    it("shows the summary, what to watch and the accuracy line, with the rest collapsed under Read more", () => {
      render(<App />);
      const coldCache = scenarios[0];
      if (coldCache === undefined) throw new Error("no scenarios");

      const details = introRegion().querySelector("details");
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);
      expect(details?.querySelector("summary")?.textContent).toBe("Read more");
      // The setting, what happens, more on what to watch and the time scale
      // are inside the disclosure...
      for (const part of [
        coldCache.intro.setting,
        coldCache.intro.whatHappens,
        coldCache.intro.watchMore,
        coldCache.intro.timeScale,
      ]) {
        expect(details?.textContent).toContain(part);
      }
      // ...and the summary, what to watch and the accuracy line with its link are not.
      const outside = [
        within(introRegion()).getByText(coldCache.summary),
        within(introRegion()).getByText(/^What to watch:/).closest("p"),
        within(introRegion()).getByText(coldCache.intro.accuracy),
        within(introRegion()).getByRole("link", { name: "What the model leaves out" }),
      ];
      for (const element of outside) {
        expect(element).not.toBeNull();
        expect(details?.contains(element)).toBe(false);
      }
    });

    it("opens Read more on a click on its summary", () => {
      render(<App />);
      const details = introRegion().querySelector("details");
      const toggle = within(introRegion()).getByText("Read more");

      fireEvent.click(toggle);

      expect(details?.open).toBe(true);
    });
  });

  it("describes each scenario button with its summary", () => {
    render(<App />);

    for (const scenario of scenarios) {
      expect(button(scenario.title).getAttribute("aria-describedby")).not.toBeNull();
      expect(screen.getByRole("button", { name: scenario.title, description: scenario.summary })).toBeDefined();
    }
  });

  it("shows the latest tick in the stat tiles, against the latency target", () => {
    render(<App />);
    const tiles = () =>
      [...screen.getByRole("region", { name: "Latest tick" }).querySelectorAll(".stat-tile")].map((tile) =>
        [...tile.querySelectorAll("dt, dd")].map((cell) => cell.textContent),
      );
    const expected = (ticks: number) =>
      currentStats(runScenario("cold-cache", ticks).metrics, LATENCY_TARGET_MS).map((tile) => [
        tile.label,
        tile.display === NO_VALUE ? tile.display : `${tile.display} ${tile.unit}`,
        tile.detail,
      ]);

    expect(tiles()).toEqual(expected(0));

    // After the cache crash at tick 60, p99 is over the target.
    click("Step one tick", 75);
    expect(tiles()).toEqual(expected(75));
    expect(tiles()[0]?.[2]).toMatch(/over the 500 ms target/);
  });

  describe("choices", () => {
    it("lists Growing pains' five choices with their labels and descriptions", () => {
      render(<App />);
      click("Growing pains");

      const panel = within(choicesPanel());
      const expected: Array<[string, RegExp]> = [
        ["Add an app server", /^Run one more instance of the application/],
        ["Add a database index", /^Index the columns the app searches by/],
        ["Add a cache", /^Keep popular reads in memory/],
        ["Upgrade the database server", /^Move the database, and any read replica, to bigger servers/],
        ["Add a read replica", /^Add a copy of the database that answers reads/],
      ];
      expect(panel.getAllByRole("button")).toHaveLength(5);
      for (const [name, description] of expected) {
        const element = panel.getByRole("button", { name, description });
        expect(isDisabled(element)).toBe(false);
        // The description is visible text, not only an attribute.
        const describedBy = element.getAttribute("aria-describedby") ?? "";
        expect(document.getElementById(describedBy)?.textContent).toMatch(description);
      }
      expect(panel.queryByText("Not available now")).toBeNull();
      expect(choiceList("Choices made")).toEqual([]);
      expect(panel.getByText("None yet.")).toBeDefined();
    });

    it("while paused, a choice is pending without moving time, and the next step applies it", () => {
      render(<App />);
      click("Growing pains");
      click("Step one tick", 5);

      choose("Add a database index");

      expect(screen.getByText(ticksRun(5, 600))).toBeDefined();
      expect(choiceList("Pending")).toEqual(["Add a database index: applies at the next tick"]);
      // The card says how to apply it, where the visitor clicked.
      expect(within(choicesPanel()).getByText("Pending: step or play to apply it")).toBeDefined();
      // The live region announces one sentence, not the whole visible list.
      const status = within(choicesPanel()).getByRole("status");
      expect(status.textContent).toBe("Add a database index will apply at the next tick.");
      expect(within(status).queryByRole("list")).toBeNull();
      expect(logLines()).toEqual([]);

      click("Step one tick");

      expect(screen.getByText(ticksRun(6, 600))).toBeDefined();
      expect(logLines()).toEqual([
        "Tick 5 choice Add a database index",
        "Tick 5 note Every write must also update the index, so writes get slightly slower.",
        "Tick 5 note The index takes up extra storage.",
      ]);
      expect(choiceList("Choices made")).toEqual(["Tick 5: Add a database index"]);
      expect(choiceList("Pending")).toEqual([]);
      expect(within(choicesPanel()).queryByText(/step or play to apply/)).toBeNull();
      // The choice is a marker line at its tick on every chart. The last four
      // charts are Growing pains'; the first four were Cold cache's.
      expect(uPlotMock.instances).toHaveLength(8);
      expect(markerLines().slice(-4)).toEqual(Array.from({ length: 4 }, () => [5]));
    });

    it("the diagram shows what a choice changed: a cache node, or one more app server", () => {
      render(<App />);
      click("Growing pains");
      click("Step one tick");
      expect(hasDiagramNode("cache")).toBe(false);
      expect(capacityLine("app")).toBe("4 servers");

      choose("Add a cache");
      click("Step one tick");

      expect(hasDiagramNode("cache")).toBe(true);
      // Added at tick 1, it starts empty: it answered nothing in its first tick.
      expect(capacityLine("cache")).toMatch(/^answers 0%, \d+% warm$/);

      choose("Add an app server");
      click("Step one tick");

      expect(capacityLine("app")).toBe("5 servers");
      expect(choiceList("Choices made")).toEqual(["Tick 1: Add a cache", "Tick 2: Add an app server"]);
    });

    it("a pending choice cannot be queued twice: it says Pending and the engine rejects nothing", () => {
      render(<App />);
      click("Growing pains");
      click("Step one tick", 5);

      choose("Add a cache");
      const addCache = choiceButton("Add a cache");
      expect(isDisabled(addCache)).toBe(true);
      expect(within(choicesPanel()).getByRole("button", { name: "Add a cache", description: /Pending/ })).toBe(addCache);
      expect(within(choicesPanel()).queryByText("Not available now")).toBeNull();

      // A double-click, or a second click while paused.
      choose("Add a cache");
      expect(choiceList("Pending")).toEqual(["Add a cache: applies at the next tick"]);

      click("Step one tick");

      expect(logLines().filter((line) => / rejected /.test(line))).toEqual([]);
      expect(choiceList("Choices made")).toEqual(["Tick 5: Add a cache"]);
      expect(choiceList("Pending")).toEqual([]);
    });

    it("a second pending choice is announced on its own", () => {
      render(<App />);
      click("Growing pains");

      choose("Add a database index");
      choose("Add a cache");

      expect(choiceList("Pending")).toEqual([
        "Add a database index: applies at the next tick",
        "Add a cache: applies at the next tick",
      ]);
      expect(within(choicesPanel()).getByRole("status").textContent).toBe("Add a cache will apply at the next tick.");
      expect(within(choicesPanel()).getAllByText("Pending: step or play to apply it")).toHaveLength(2);
    });

    it("can be made before the first tick, and applies on the first step", () => {
      render(<App />);
      click("Growing pains");

      choose("Add a cache");
      expect(choiceList("Pending")).toEqual(["Add a cache: applies at the next tick"]);
      expect(screen.getByText(ticksRun(0, 600))).toBeDefined();

      click("Step one tick");

      expect(choiceList("Choices made")).toEqual(["Tick 0: Add a cache"]);
    });

    it("an unavailable choice says so and does nothing when clicked", () => {
      render(<App />);
      click("Growing pains");
      choose("Add a cache");
      click("Step one tick");

      // There is a cache now, so the engine no longer offers another one.
      const addCache = choiceButton("Add a cache");
      expect(isDisabled(addCache)).toBe(true);
      expect(within(choicesPanel()).getByRole("button", { name: "Add a cache", description: /Not available now/ })).toBe(
        addCache,
      );
      expect(within(choicesPanel()).getAllByText("Not available now")).toHaveLength(1);

      fireEvent.click(addCache);
      expect(choiceList("Pending")).toEqual([]);
      click("Step one tick");

      expect(choiceList("Choices made")).toEqual(["Tick 0: Add a cache"]);
      expect(logLines().filter((line) => / rejected /.test(line))).toEqual([]);
    });

    it("disables every choice once the run has finished", () => {
      render(<App />);
      click("Step one tick", 300);

      const buttons = within(choicesPanel()).getAllByRole("button");
      expect(buttons.map(isDisabled)).toEqual(buttons.map(() => true));

      fireEvent.click(choiceButton("Upgrade the database server"));
      expect(choiceList("Pending")).toEqual([]);
    });

    it("reset clears the choices made and pending", () => {
      render(<App />);
      click("Growing pains");
      choose("Add a database index");
      click("Step one tick");
      choose("Add a cache");
      expect(choiceList("Choices made")).toHaveLength(1);
      expect(choiceList("Pending")).toHaveLength(1);

      click("Reset");

      expect(choiceList("Choices made")).toEqual([]);
      expect(choiceList("Pending")).toEqual([]);
      expect(isDisabled(choiceButton("Add a database index"))).toBe(false);
    });

    it("switching scenario clears the choices made and pending", () => {
      render(<App />);
      choose("Upgrade the database server");
      click("Step one tick");
      choose("Add an app server");
      expect(choiceList("Choices made")).toEqual(["Tick 0: Upgrade the database server"]);
      expect(choiceList("Pending")).toHaveLength(1);

      click("Growing pains");

      expect(choiceList("Choices made")).toEqual([]);
      expect(choiceList("Pending")).toEqual([]);
      expect(within(choicesPanel()).getAllByRole("button")).toHaveLength(5);
    });

    describe("while playing (fake timers)", () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("applies on the next timer firing, with no extra step", () => {
        render(<App />);
        click("Growing pains");
        click("Play");
        act(() => {
          vi.advanceTimersByTime(TIMER_INTERVAL_MS);
        });
        expect(screen.getByText(ticksRun(1, 600))).toBeDefined();

        choose("Add a cache");

        expect(screen.getByText(ticksRun(1, 600))).toBeDefined();
        expect(choiceList("Pending")).toEqual(["Add a cache: applies at the next tick"]);
        // Playing applies it by itself, so the card says only "Pending".
        expect(within(choicesPanel()).getByRole("button", { name: "Add a cache", description: /Pending$/ })).toBeDefined();
        expect(within(choicesPanel()).queryByText(/step or play to apply/)).toBeNull();

        act(() => {
          vi.advanceTimersByTime(TIMER_INTERVAL_MS);
        });

        expect(screen.getByText(ticksRun(2, 600))).toBeDefined();
        expect(choiceList("Choices made")).toEqual(["Tick 1: Add a cache"]);
        expect(choiceList("Pending")).toEqual([]);
      });
    });
  });

  // The Growing pains story, through the page. The first case is the
  // baseline: without a choice, the database is overloaded at ticks 130 and
  // 200, so the other cases' checks at those ticks mean something. The same
  // stories are checked headlessly, on end-to-end outcomes, in
  // src/scenarios/scenarios.test.ts.
  describe("Growing pains story", () => {
    it("with no choice, the database is overloaded at ticks 130 and 200", () => {
      render(<App />);
      click("Growing pains");

      click("Step one tick", 130);
      expect(isOverloadedNode("db")).toBe(true);

      click("Step one tick", 70);
      expect(screen.getByText(ticksRun(200, 600))).toBeDefined();
      expect(isOverloadedNode("db")).toBe(true);
      expect(choiceList("Choices made")).toEqual([]);
    });

    it("adding an app server at tick 200 leaves the database overloaded", () => {
      render(<App />);
      click("Growing pains");
      click("Step one tick", 200);
      expect(isOverloadedNode("db")).toBe(true);

      choose("Add an app server");
      click("Step one tick", 30);

      expect(choiceList("Choices made")).toEqual(["Tick 200: Add an app server"]);
      expect(isOverloadedNode("db")).toBe(true);
    });

    it("adding a cache at tick 20 keeps the database below 100% past the point where it would overload", () => {
      render(<App />);
      click("Growing pains");
      click("Step one tick", 20);
      choose("Add a cache");

      let tick = 20;
      for (const until of [130, 160, 200]) {
        click("Step one tick", until - tick);
        tick = until;
        expect(screen.getByText(ticksRun(until, 600))).toBeDefined();
        expect(isOverloadedNode("db")).toBe(false);
      }
      expect(choiceList("Choices made")).toEqual(["Tick 20: Add a cache"]);
    });

    it("adding a cache at tick 200 brings the overloaded database back below 100%, once it has warmed up", () => {
      // Recorded db utilisation: 1.51 at tick 200, 1.38 at 210, 1.00 at 236,
      // 0.57 at 270. A cache added under load starts cold, so it takes a
      // while; the check at 270 leaves a wide margin.
      render(<App />);
      click("Growing pains");
      click("Step one tick", 200);
      expect(isOverloadedNode("db")).toBe(true);

      choose("Add a cache");
      click("Step one tick", 11);
      expect(screen.getByText(ticksRun(211, 600))).toBeDefined();
      expect(isOverloadedNode("db")).toBe(true);

      click("Step one tick", 60);

      expect(screen.getByText(ticksRun(271, 600))).toBeDefined();
      expect(choiceList("Choices made")).toEqual(["Tick 200: Add a cache"]);
      expect(isOverloadedNode("db")).toBe(false);
    });
  });

  // The Cold cache story, through the page. The cache crashes at tick 60
  // and comes back by itself, empty, at tick 120. The first case is the
  // baseline: without a choice, the database is overloaded during the
  // outage. The same stories are checked headlessly, on end-to-end
  // outcomes, in src/scenarios/scenarios.test.ts.
  describe("Cold cache story", () => {
    /** The diagram's edge element, or null if it is not drawn. */
    function diagramEdge(from: string, to: string): Element | null {
      return screen
        .getByRole("img", { name: "Architecture diagram" })
        .querySelector(`.diagram-edge[data-from="${from}"][data-to="${to}"]`);
    }

    /** "answers 12%, 35% warm" → 0.35, "cold" → 0, "warm" → 1. */
    function cacheWarmthShown(): number {
      const label = capacityLine("cache") ?? "";
      if (label.endsWith(", cold")) return 0;
      if (label.endsWith(", warm")) return 1;
      const match = /, (\d+)% warm$/.exec(label);
      if (match === null) throw new Error(`no warmth in ${label}`);
      return Number(match[1]) / 100;
    }

    it("with no choice, the database is overloaded during the outage", () => {
      render(<App />);
      click("Step one tick", 60);
      expect(isOverloadedNode("db")).toBe(false);

      let tick = 60;
      for (const until of [61, 90, 119]) {
        click("Step one tick", until - tick);
        tick = until;
        expect(screen.getByText(ticksRun(until, 300))).toBeDefined();
        expect(isOverloadedNode("db")).toBe(true);
      }
      expect(choiceList("Choices made")).toEqual([]);
    });

    it("restarting the cache brings it back cold, it warms up, and the cache's own return then changes nothing", () => {
      render(<App />);
      click("Step one tick", 61);
      expect(capacityLine("cache")).toBe("answers 0%, cold");

      choose("Restart the cache");
      click("Step one tick");

      expect(choiceList("Choices made")).toEqual(["Tick 61: Restart the cache"]);
      expect(diagramNode("cache").querySelector(".diagram-node__health")?.textContent).toBe("up");
      const justBack = cacheWarmthShown();
      expect(justBack).toBeGreaterThan(0);
      expect(justBack).toBeLessThan(0.05);
      // An empty cache answers little, so the database stays overloaded for a while.
      expect(isOverloadedNode("db")).toBe(true);

      click("Step one tick", 30);
      expect(cacheWarmthShown()).toBeGreaterThan(justBack + 0.2);
      expect(cacheWarmthShown()).toBeLessThan(1);

      click("Step one tick", 30);
      expect(screen.getByText(ticksRun(122, 300))).toBeDefined();
      expect(logLines().filter((line) => line.startsWith("Tick 120 "))).toEqual([
        'Tick 120 incident "The cache server is back, but empty" changed nothing: it had already happened',
      ]);
    });

    it("a restart queued just before the cache comes back by itself is rejected, with the engine's reason", () => {
      render(<App />);
      click("Step one tick", 120);
      // The next tick is 120: the cache is still down and empty, so the choice is offered.
      expect(isDisabled(choiceButton("Restart the cache"))).toBe(false);

      choose("Restart the cache");
      click("Step one tick");

      // The incident comes first in the tick, so the cache is already back.
      expect(logLines().filter((line) => line.startsWith("Tick 120 "))).toEqual([
        "Tick 120 incident The cache server is back, but empty",
        'Tick 120 rejected "Restart the cache" is not available right now',
      ]);
      expect(choiceList("Choices made")).toEqual([]);
    });

    it("turning away some browsing shows on the load balancer, keeps the database below 100%, and stopping clears it", () => {
      render(<App />);
      click("Step one tick", 61);
      expect(capacityLine("lb")).toBeNull();

      choose("Turn away some browsing");
      click("Step one tick");

      expect(capacityLine("lb")).toBe("sheds 60% of reads");
      let tick = 62;
      for (const until of [70, 90, 119]) {
        click("Step one tick", until - tick);
        tick = until;
        expect(screen.getByText(ticksRun(until, 300))).toBeDefined();
        expect(isOverloadedNode("db")).toBe(false);
      }

      choose("Stop turning away browsing");
      click("Step one tick");

      expect(capacityLine("lb")).toBeNull();
      expect(choiceList("Choices made")).toEqual(["Tick 61: Turn away some browsing", "Tick 119: Stop turning away browsing"]);
    });

    it("adding a read replica draws a Read replica box, fed by an edge that carries reads only, but the database stays overloaded", () => {
      render(<App />);
      click("Step one tick", 61);
      expect(hasDiagramNode("replica")).toBe(false);

      choose("Add a read replica");
      click("Step one tick");

      expect(diagramNode("replica").querySelector(".diagram-node__type")?.textContent).toBe("Read replica");
      expect(capacityLine("replica")).toBe("2 cores");
      expect(diagramEdge("cache", "replica")?.querySelector(".diagram-edge__classes")?.textContent).toBe("reads only");
      expect(diagramEdge("cache", "db")?.querySelector(".diagram-edge__classes")).toBeNull();
      expect(choiceList("Choices made")).toEqual(["Tick 61: Add a read replica"]);

      // A replica takes half the reads, not orders: the database still gets
      // every order and the other half of the reads, so once its queue has
      // settled it stays just over 100% (about 102%) for the rest of the outage.
      let tick = 62;
      for (const until of [70, 90, 119]) {
        click("Step one tick", until - tick);
        tick = until;
        expect(screen.getByText(ticksRun(until, 300))).toBeDefined();
        expect(isOverloadedNode("db")).toBe(true);
      }
    });

    it("upgrading the database at tick 61 takes it out of overload for the rest of the outage", () => {
      render(<App />);
      click("Step one tick", 61);
      expect(isOverloadedNode("db")).toBe(true);

      choose("Upgrade the database server");
      click("Step one tick");

      expect(choiceList("Choices made")).toEqual(["Tick 61: Upgrade the database server"]);
      expect(capacityLine("db")).toBe("4 cores");
      let tick = 62;
      for (const until of [70, 90, 119]) {
        click("Step one tick", until - tick);
        tick = until;
        expect(screen.getByText(ticksRun(until, 300))).toBeDefined();
        expect(isOverloadedNode("db")).toBe(false);
      }
    });

    it("adding an app server at tick 61 leaves the database overloaded", () => {
      render(<App />);
      click("Step one tick", 61);
      expect(isOverloadedNode("db")).toBe(true);

      choose("Add an app server");
      click("Step one tick");

      expect(choiceList("Choices made")).toEqual(["Tick 61: Add an app server"]);
      expect(capacityLine("app")).toBe("7 servers");
      let tick = 62;
      for (const until of [70, 90, 119]) {
        click("Step one tick", until - tick);
        tick = until;
        expect(screen.getByText(ticksRun(until, 300))).toBeDefined();
        expect(isOverloadedNode("db")).toBe(true);
      }
    });
  });

  // The run summary at the end of a run, through the page and the real
  // engine. The expected numbers come from the same runs played headlessly
  // (testRuns.ts), which step many ticks at once.
  describe("run summary", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Plays at 8× to the end of the run. */
    function playToEnd(): void {
      click("Speed 8×");
      click("Play");
      act(() => {
        vi.advanceTimersByTime(TIMER_INTERVAL_MS * 40);
      });
      expect(screen.getByText("Finished")).toBeDefined();
    }

    /** Steps to tick 30, adds a read replica, and plays to the end. */
    function playColdCacheWithReplica(): void {
      click("Step one tick", 30);
      choose("Add a read replica");
      playToEnd();
    }

    function debrief(): HTMLElement {
      return screen.getByRole("dialog", { name: "Run summary" });
    }

    function queryDebrief(): HTMLElement | null {
      return screen.queryByRole("dialog", { name: "Run summary" });
    }

    /** The values in one table row, without its label. */
    function row(label: string): string[] {
      const header = within(debrief()).getByRole("rowheader", { name: label });
      return [...(header.parentElement?.querySelectorAll("td") ?? [])].map((cell) => cell.textContent);
    }

    function values(summary: RunSummary): string[] {
      return [
        formatCount(summary.failedRequests),
        formatTicksOverTarget(summary),
        formatHighestP99(summary),
        formatMonthlyCost(summary),
      ];
    }

    const ROW_LABELS = [
      "Failed requests",
      "Ticks over the 500 ms target",
      "Highest p99 latency",
      "Final monthly cost (illustrative)",
    ];

    it("opens by itself at the end of a run, with the run next to no choices and the choice's notes", () => {
      render(<App />);
      playColdCacheWithReplica();

      const yours = summariseRun(
        runScenario("cold-cache", 300, [{ type: "choose", choiceId: "addReadReplica" }], 30).history,
        LATENCY_TARGET_MS,
      );
      const noChoices = summariseRun(runScenario("cold-cache", 300).history, LATENCY_TARGET_MS);

      expect(within(debrief()).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
        "Your run",
        "No choices",
      ]);
      const yourValues = values(yours);
      const noChoiceValues = values(noChoices);
      ROW_LABELS.forEach((label, index) => {
        expect(row(label)).toEqual([yourValues[index], noChoiceValues[index]]);
      });

      const choices = within(debrief()).getByRole("list", { name: "Choices you made" });
      expect(within(choices).getByText("Tick 30: Add a read replica")).toBeDefined();
      expect(within(choices).getByText(/runs slightly behind the database/)).toBeDefined();
      expect(document.activeElement).toBe(within(debrief()).getByRole("button", { name: "Close" }));
      expect(rankingWordsIn(debrief().textContent)).toEqual([]);
    });

    it("closes to Show run summary, which reopens it; Escape closes it too", () => {
      render(<App />);
      playColdCacheWithReplica();

      fireEvent.click(within(debrief()).getByRole("button", { name: "Close" }));
      expect(queryDebrief()).toBeNull();
      expect(document.activeElement).toBe(button("Show run summary"));

      click("Show run summary");
      expect(within(debrief()).getByText("Tick 30: Add a read replica")).toBeDefined();

      fireEvent.keyDown(within(debrief()).getByRole("button", { name: "Close" }), { key: "Escape" });
      expect(queryDebrief()).toBeNull();
      expect(document.activeElement).toBe(button("Show run summary"));
    });

    it("reset closes and clears it, and the next run's summary starts afresh", () => {
      render(<App />);
      playColdCacheWithReplica();
      fireEvent.click(within(debrief()).getByRole("button", { name: "Close" }));

      click("Reset");

      expect(queryDebrief()).toBeNull();
      expect(screen.queryByRole("button", { name: "Show run summary" })).toBeNull();

      playToEnd();
      expect(within(debrief()).getByText(/You made no choices/)).toBeDefined();
      expect(within(debrief()).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Your run"]);
      expect(within(debrief()).queryByText(/Add a read replica/)).toBeNull();
      expect(rankingWordsIn(debrief().textContent)).toEqual([]);
    });

    it("loading another scenario closes and clears it", () => {
      render(<App />);
      playToEnd();
      fireEvent.click(within(debrief()).getByRole("button", { name: "Close" }));

      click("Growing pains");

      expect(queryDebrief()).toBeNull();
      expect(screen.queryByRole("button", { name: "Show run summary" })).toBeNull();
    });

    it("in Growing pains, says the counts cover the 600 seconds run, not the 6 months they stand for", () => {
      render(<App />);
      click("Growing pains");
      click("Speed 8×");
      click("Play");
      act(() => {
        vi.advanceTimersByTime(TIMER_INTERVAL_MS * 80);
      });

      expect(within(debrief()).getByText(/^Failed requests are/).textContent).toMatch(
        /the 600 ticks stand for about 6 months.*count what happened in those 600 seconds/,
      );
    });

    it("is not there before the run has finished", () => {
      render(<App />);
      click("Step one tick", 10);

      expect(queryDebrief()).toBeNull();
      expect(screen.queryByRole("button", { name: "Show run summary" })).toBeNull();
    });
  });

  // The assumptions page replaces the simulator while the hash is
  // #assumptions. jsdom follows the links' hrefs and fires "hashchange" on a
  // timer of its own, so these tests wait for the page with findBy, on real
  // timers.
  describe("assumptions page", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function headerLink(): HTMLElement {
      return within(screen.getByRole("navigation", { name: "About" })).getByRole("link", { name: "Assumptions" });
    }

    function introLink(): HTMLElement {
      return within(screen.getByRole("region", { name: /^About / })).getByRole("link", {
        name: "What the model leaves out",
      });
    }

    async function followTo(link: HTMLElement): Promise<HTMLElement> {
      fireEvent.click(link);
      return screen.findByRole("heading", { level: 2, name: "Assumptions and limits" });
    }

    async function goBack(): Promise<void> {
      const [back] = screen.getAllByRole("link", { name: "Back to the simulator" });
      if (back === undefined) throw new Error("no back link");
      fireEvent.click(back);
      await screen.findByRole("heading", { level: 2, name: "Architecture" });
    }

    it("opens from the header link in place of the simulator, with its heading focused and its own title", async () => {
      render(<App />);

      const heading = await followTo(headerLink());

      expect(window.location.hash).toBe("#assumptions");
      expect(document.activeElement).toBe(heading);
      expect(document.title).toBe("Assumptions · SystemSim");
      expect(headerLink().getAttribute("aria-current")).toBe("page");
      expect(screen.queryByRole("img", { name: "Architecture diagram" })).toBeNull();
      expect(screen.getByRole("heading", { level: 3, name: "What the numbers are" })).toBeDefined();
      expect(screen.getByText("Work for a request that timed out is free by default")).toBeDefined();
    });

    it("back to the simulator keeps the run's tick count and choices, and focus returns to the header link", async () => {
      render(<App />);
      click("Step one tick", 7);
      choose("Add a read replica");
      click("Step one tick");

      await followTo(headerLink());
      await goBack();

      expect(screen.getByText(ticksRun(8, 300))).toBeDefined();
      expect(choiceList("Choices made")).toEqual(["Tick 7: Add a read replica"]);
      expect(hasDiagramNode("replica")).toBe(true);
      expect(document.activeElement).toBe(headerLink());
      expect(document.title).toBe("SystemSim");
      expect(headerLink().getAttribute("aria-current")).toBeNull();
    });

    it("opens from the scenario intro's accuracy line, and focus returns to that link", async () => {
      render(<App />);
      click("Growing pains");

      await followTo(introLink());
      await goBack();

      expect(screen.getByRole("heading", { level: 2, name: "About Growing pains" })).toBeDefined();
      expect(document.activeElement).toBe(introLink());
    });

    it("pauses a playing run when it opens", async () => {
      vi.useFakeTimers();
      render(<App />);
      click("Play");
      act(() => {
        vi.advanceTimersByTime(TIMER_INTERVAL_MS * 3);
      });
      expect(screen.getByText(ticksRun(3, 300))).toBeDefined();
      vi.useRealTimers();

      await followTo(headerLink());
      await goBack();

      expect(screen.getByText(ticksRun(3, 300))).toBeDefined();
      expect(button("Play")).toBeDefined();
      expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    });

    it("the run summary's link closes the dialog, opens the page, and back returns focus to Show run summary", async () => {
      vi.useFakeTimers();
      render(<App />);
      click("Step one tick", 30);
      choose("Add a read replica");
      click("Speed 8×");
      click("Play");
      act(() => {
        vi.advanceTimersByTime(TIMER_INTERVAL_MS * 40);
      });
      vi.useRealTimers();
      const dialog = screen.getByRole("dialog", { name: "Run summary" });

      await followTo(within(dialog).getByRole("link", { name: "What the model leaves out" }));

      expect(screen.queryByRole("dialog")).toBeNull();
      await goBack();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText(ticksRun(300, 300))).toBeDefined();
      expect(document.activeElement).toBe(button("Show run summary"));
    });

    // The browser's back and forward buttons change the hash without the
    // dialog's close event, which is what setting the hash here does too.
    it("a hash change while the run summary is open closes it, so coming back does not reopen it", async () => {
      vi.useFakeTimers();
      render(<App />);
      click("Speed 8×");
      click("Play");
      act(() => {
        vi.advanceTimersByTime(TIMER_INTERVAL_MS * 40);
      });
      vi.useRealTimers();
      expect(screen.getByRole("dialog", { name: "Run summary" })).toBeDefined();

      window.location.hash = ASSUMPTIONS_HASH;
      await screen.findByRole("heading", { level: 2, name: "Assumptions and limits" });
      window.location.hash = "";
      await screen.findByRole("heading", { level: 2, name: "Architecture" });

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(headerLink());
      click("Show run summary");
      expect(screen.getByRole("dialog", { name: "Run summary" })).toBeDefined();
    });

    it("restores the title the document started with, not a fixed one", async () => {
      document.title = "Starting title";
      render(<App />);

      await followTo(headerLink());
      expect(document.title).toBe("Assumptions · SystemSim");
      await goBack();

      expect(document.title).toBe("Starting title");
    });

    it("shows the simulator for an empty hash, and the page for #assumptions on load", async () => {
      window.history.replaceState(null, "", "/#assumptions");
      render(<App />);
      expect(screen.getByRole("heading", { level: 2, name: "Assumptions and limits" })).toBeDefined();

      window.location.hash = "";
      expect(await screen.findByRole("heading", { level: 2, name: "Architecture" })).toBeDefined();
    });
  });
});
