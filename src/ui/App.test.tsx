import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type uPlot from "uplot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App.tsx";
import { TIMER_INTERVAL_MS } from "./playback/index.ts";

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

/** Play/Pause, Step and Reset use aria-disabled so they keep focus. */
function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

function ticksRun(run: number, total: number): string {
  return `${String(run)} of ${String(total)} ticks run`;
}

function diagramNode(id: string): Element {
  const element = screen.getByRole("img", { name: "Architecture diagram" }).querySelector(`[data-node-id="${id}"]`);
  if (element === null) throw new Error(`node ${id} not rendered`);
  return element;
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

  it("loads Cold cache on start at tick 0 and shows the panels", () => {
    render(<App />);

    expect(screen.getByText(ticksRun(0, 300))).toBeDefined();
    expect(button("Cold cache").getAttribute("aria-pressed")).toBe("true");
    expect(button("Growing pains").getAttribute("aria-pressed")).toBe("false");
    for (const name of ["Scenario", "Playback", "Architecture", "Events", "Metrics"]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeDefined();
    }
    expect(screen.getByRole("heading", { level: 3, name: "End-to-end latency" })).toBeDefined();
  });

  it("switching to Growing pains starts it at tick 0 and shows the compressed time", () => {
    render(<App />);
    click("Step one tick", 5);
    expect(screen.getByText(ticksRun(5, 300))).toBeDefined();

    click("Growing pains");

    expect(screen.getByText(new RegExp(ticksRun(0, 600)))).toBeDefined();
    expect(screen.getByText(/600 ticks = about 6 months/)).toBeDefined();
    expect(button("Growing pains").getAttribute("aria-pressed")).toBe("true");
    expect(within(eventLog()).getByText("No events yet.")).toBeDefined();
  });

  it("passes a compressed-time axis label to the graphs for Growing pains", () => {
    render(<App />);
    click("Growing pains");

    const lastChart = uPlotMock.constructor.mock.calls.at(-1) as unknown as [{ axes?: { label?: string }[] }];
    const labels = (lastChart[0].axes ?? []).map((axis) => axis.label);
    expect(labels).toContain("Ticks (600 = about 6 months)");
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
    expect(within(eventLog()).getByText("No events yet.")).toBeDefined();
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

    expect(screen.getByText("Finished — reset to run again")).toBeDefined();
    expect(screen.getByText(ticksRun(300, 300))).toBeDefined();
    expect(isDisabled(button("Play"))).toBe(true);
    expect(isDisabled(button("Step one tick"))).toBe(true);
    expect(isDisabled(button("Reset"))).toBe(false);
  });

  it("every scenario and playback control is a button with an accessible name", () => {
    render(<App />);

    const expected = {
      Scenario: ["Cold cache", "Growing pains"],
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

    expect(status.textContent).toBe("Finished — reset to run again");
  });

  it("clicking the scenario that is already loaded keeps the run", () => {
    render(<App />);
    click("Step one tick", 5);

    click("Cold cache");

    expect(screen.getByText(ticksRun(5, 300))).toBeDefined();
    expect(button("Cold cache").getAttribute("aria-pressed")).toBe("true");
  });
});
