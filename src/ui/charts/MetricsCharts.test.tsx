import { render, screen } from "@testing-library/react";
import type uPlot from "uplot";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TickMetrics } from "../../engine/index.ts";
import { runScenario } from "../testRuns.ts";
import { themes } from "../tokens.ts";
import { latencyData, markersFrom } from "./chartData.ts";
import { MetricsCharts } from "./MetricsCharts.tsx";

// jsdom has no canvas, so uPlot is replaced with a fake that draws nothing
// but records how it was constructed.
const uPlotMock = vi.hoisted(() => {
  const constructor = Object.assign(
    vi.fn(function (this: Record<string, unknown>) {
      this.setData = vi.fn();
      this.setSize = vi.fn();
      this.destroy = vi.fn();
    }),
    { pxRatio: 2 },
  );
  return { constructor };
});

vi.mock("uplot", () => ({ default: uPlotMock.constructor }));

/** The options and data each chart was created with, in creation order. */
function createdCharts() {
  return uPlotMock.constructor.mock.calls.map((call) => {
    const [opts, data] = call as unknown as [uPlot.Options, uPlot.AlignedData];
    return { opts, data };
  });
}

function shortHistory(): readonly TickMetrics[] {
  return runScenario("cold-cache", 5).history;
}

const headings = ["End-to-end latency", "Error rate", "Throughput", "Monthly cost (illustrative)"];

describe("MetricsCharts", () => {
  beforeEach(() => {
    uPlotMock.constructor.mockClear();
  });

  it("renders the four charts with headings for a short history", () => {
    const history = shortHistory();
    expect(history).toHaveLength(5);

    render(<MetricsCharts history={history} theme="dark" />);

    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(headings);
  });

  it("renders without crashing on an empty history", () => {
    render(<MetricsCharts history={[]} theme="dark" />);

    expect(screen.getAllByRole("heading")).toHaveLength(4);
  });

  it("creates four charts with numeric (not time) x scales and the expected series", () => {
    const history = shortHistory();
    render(<MetricsCharts history={history} theme="dark" />);

    const charts = createdCharts();
    expect(charts).toHaveLength(4);
    for (const { opts } of charts) expect(opts.scales?.x?.time).toBe(false);
    expect(charts.map(({ opts }) => opts.series.map((series) => series.label))).toEqual([
      ["Tick", "p50", "p99", "Target (500 ms)"],
      ["Tick", "Error rate"],
      ["Tick", "Offered", "Completed", "Failed", "Waiting to retry"],
      ["Tick", "Monthly cost"],
    ]);
    expect(charts[0]?.data).toEqual(latencyData(history));
  });

  it("starts y scales at 0 with headroom, at least up to 1, and caps the error rate at 100%", () => {
    render(<MetricsCharts history={shortHistory()} theme="dark" />);

    const ranges = createdCharts().map(({ opts }) => opts.scales?.y?.range as uPlot.Range.Function);
    const chart = {} as uPlot;
    for (const range of ranges) {
      expect(range(chart, 5, 40, "y")).toEqual([0, 44]);
      expect(range(chart, null as unknown as number, null as unknown as number, "y")).toEqual([0, 1]);
      expect(range(chart, 0, 0, "y")).toEqual([0, 1]);
      // Floating-point residue (Cold cache with a read replica reports an
      // error rate of about 1e-17 %) must not become the whole scale, or the
      // flat zero line is drawn at the top and every axis label reads "0".
      expect(range(chart, 0, 1.3e-17, "y")).toEqual([0, 1]);
      expect(range(chart, 0, 0.5, "y")).toEqual([0, 1]);
      expect(range(chart, 0, 2, "y")).toEqual([0, 2.2]);
    }
    const errorRange = ranges[1]!;
    expect(errorRange(chart, 0, 100, "y")).toEqual([0, 100]);
  });

  it("writes rates in the throughput legend the same way as the diagram", () => {
    render(<MetricsCharts history={shortHistory()} theme="dark" />);

    const throughput = createdCharts()[2]?.opts.series ?? [];
    const chart = {} as uPlot;
    for (const series of throughput.slice(1)) {
      const value = series.value as (chart: uPlot, value: number | null) => string;
      expect(value(chart, 20_000)).toBe("20K rps");
      expect(value(chart, 1234.5)).toBe("1,235 rps");
      expect(value(chart, null)).toBe("–");
    }
  });

  it("scales dash patterns by uPlot's pixel ratio", () => {
    render(<MetricsCharts history={shortHistory()} theme="dark" />);

    const p99 = createdCharts()[0]?.opts.series[2];
    expect(p99?.dash).toEqual([16, 6]); // [8, 3] at pxRatio 2
  });

  it("uses the time label on every x axis, and recreates the charts only when it changes", () => {
    const history = shortHistory();
    const { rerender } = render(<MetricsCharts history={history} theme="dark" />);
    for (const { opts } of createdCharts()) expect(opts.axes?.[0]?.label).toBe("Simulated time (s)");

    rerender(<MetricsCharts history={[...history]} theme="dark" />);
    expect(createdCharts()).toHaveLength(4);

    rerender(<MetricsCharts history={history} timeLabel="Simulated time (about 6 months)" theme="dark" />);
    const charts = createdCharts();
    expect(charts).toHaveLength(8);
    for (const { opts } of charts.slice(4)) expect(opts.axes?.[0]?.label).toBe("Simulated time (about 6 months)");
  });

  it("draws in the dark theme's colours and rebuilds in the light ones after a change", () => {
    // The cache fails at tick 60 and the database is upgraded at tick 70: one marker of each kind.
    const { history } = runScenario("cold-cache", 80, [{ type: "choose", choiceId: "upgradeDatabase" }], 70);
    expect(markersFrom(history).map((marker) => marker.kind)).toEqual(["incident", "choice"]);
    /** The p50 line's, the latency x axis's and the cost line's colours of the charts created from `first` on. */
    const lineColours = (first: number) => {
      const charts = createdCharts();
      const latency = charts[first]?.opts;
      return {
        p50: latency?.series[1]?.stroke,
        axis: latency?.axes?.[0]?.stroke,
        grid: latency?.axes?.[0]?.grid?.stroke,
        cost: charts[first + 3]?.opts.series[1]?.stroke,
      };
    };
    /** The colours the latest chart's marker plugin strokes its markers in, on a fake canvas. */
    const markerColours = () => {
      const seen: string[] = [];
      const ctx = {
        strokeStyle: "",
        save: vi.fn(),
        restore: vi.fn(),
        setLineDash: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(() => seen.push(ctx.strokeStyle)),
      };
      // Every tick at x = 50, inside the plot.
      const chart = { ctx, bbox: { left: 0, top: 0, width: 100, height: 50 }, valToPos: () => 50 } as unknown as uPlot;
      const [opts] = uPlotMock.constructor.mock.calls.at(-1) as unknown as [uPlot.Options];
      (opts.plugins?.[0]?.hooks.draw as (chart: uPlot) => void)(chart);
      return seen;
    };

    const { rerender } = render(<MetricsCharts history={history} theme="dark" />);
    const dark = themes.dark;
    expect(lineColours(0)).toEqual({ p50: dark.accent, axis: dark.textMuted, grid: dark.border, cost: dark.accent });
    expect(markerColours()).toEqual([dark.incident, dark.choice]);

    rerender(<MetricsCharts history={history} theme="light" />);
    expect(createdCharts()).toHaveLength(8);
    const light = themes.light;
    expect(lineColours(4)).toEqual({ p50: light.accent, axis: light.textMuted, grid: light.border, cost: light.accent });
    expect(markerColours()).toEqual([light.incident, light.choice]);
  });
});
