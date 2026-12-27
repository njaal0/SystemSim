import { render } from "@testing-library/react";
import { StrictMode } from "react";
import type uPlot from "uplot";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChartData, ChartMarker } from "./chartData.ts";
import { UPlotChart } from "./UPlotChart.tsx";

// jsdom has no canvas, so uPlot is replaced with a recording fake.
const uPlotMock = vi.hoisted(() => {
  const instances: { setData: ReturnType<typeof vi.fn>; setSize: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }[] = [];
  const constructor = Object.assign(
    vi.fn(function (this: (typeof instances)[number]) {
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

const options = { series: [{}, { label: "value" }] };
const first: ChartData = [[0, 1], [10, 20]];
const second: ChartData = [[0, 1, 2], [10, 20, 30]];
const colours = { incident: "#aa0000", choice: "#00aa00" };

describe("UPlotChart", () => {
  beforeEach(() => {
    uPlotMock.constructor.mockClear();
    uPlotMock.instances.length = 0;
  });

  it("creates the chart once with the data and a size, inside its container", () => {
    const { container } = render(<UPlotChart options={options} data={first} markerColours={colours} height={150} />);

    expect(uPlotMock.constructor).toHaveBeenCalledTimes(1);
    const [opts, data, target] = uPlotMock.constructor.mock.calls[0] as unknown as [
      { width: number; height: number; plugins: unknown[] },
      ChartData,
      HTMLElement,
    ];
    expect(data).toBe(first);
    expect(opts.height).toBe(150);
    expect(opts.width).toBeGreaterThan(0);
    expect(opts.plugins).toHaveLength(1); // the marker plugin
    expect(target).toBe(container.firstChild);
  });

  it("updates the data with setData instead of creating a second chart", () => {
    const { rerender } = render(<UPlotChart options={options} data={first} markerColours={colours} />);
    rerender(<UPlotChart options={options} data={second} markerColours={colours} />);

    expect(uPlotMock.constructor).toHaveBeenCalledTimes(1);
    expect(uPlotMock.instances[0]?.setData).toHaveBeenLastCalledWith(second);
  });

  it("does not touch the chart when it re-renders with the same data", () => {
    const { rerender } = render(<UPlotChart options={options} data={first} markerColours={colours} />);
    const calls = uPlotMock.instances[0]?.setData.mock.calls.length;
    rerender(<UPlotChart options={options} data={first} markerColours={colours} />);

    expect(uPlotMock.instances[0]?.setData.mock.calls.length).toBe(calls);
  });

  it("destroys the chart on unmount", () => {
    const { unmount } = render(<UPlotChart options={options} data={first} markerColours={colours} />);
    unmount();

    expect(uPlotMock.instances).toHaveLength(1);
    expect(uPlotMock.instances[0]?.destroy).toHaveBeenCalledTimes(1);
  });

  it("resizes with its container when ResizeObserver exists, and stops observing on unmount", () => {
    let onResize: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          onResize = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    try {
      const { unmount } = render(<UPlotChart options={options} data={first} markerColours={colours} height={120} />);
      onResize?.();

      expect(uPlotMock.instances[0]?.setSize).toHaveBeenCalledWith({ width: expect.any(Number) as unknown, height: 120 });
      unmount();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("destroys every chart but the last when StrictMode runs the effects twice", () => {
    const disconnect = vi.fn();
    let observers = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor() {
          observers += 1;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    try {
      const { unmount } = render(
        <StrictMode>
          <UPlotChart options={options} data={first} markerColours={colours} />
        </StrictMode>,
      );

      const { instances } = uPlotMock;
      expect(instances.length).toBeGreaterThan(1);
      for (const instance of instances.slice(0, -1)) expect(instance.destroy).toHaveBeenCalledTimes(1);
      expect(instances.at(-1)?.destroy).not.toHaveBeenCalled();
      expect(disconnect).toHaveBeenCalledTimes(observers - 1);

      unmount();
      expect(disconnect).toHaveBeenCalledTimes(observers);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the marker plugin", () => {
  beforeEach(() => {
    uPlotMock.constructor.mockClear();
    uPlotMock.instances.length = 0;
  });

  /** A fake chart where x values map to canvas pixels 1:1, plotted from 0 to 100. */
  function fakeChart() {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      lineWidth: 0,
      strokeStyle: "",
    };
    const chart = {
      ctx,
      bbox: { left: 0, top: 0, width: 100, height: 50 },
      valToPos: (value: number) => value,
    };
    return { chart: chart as unknown as uPlot, ctx };
  }

  /** The draw hook of the marker plugin the latest chart was created with. */
  function drawHook() {
    const [opts] = uPlotMock.constructor.mock.calls.at(-1) as unknown as [uPlot.Options];
    return opts.plugins?.[0]?.hooks.draw as (chart: uPlot) => void;
  }

  const inRange: ChartMarker[] = [
    { tick: 20, kind: "incident", text: "The cache server crashes" },
    { tick: 70, kind: "choice", text: "Upgrade the database" },
  ];

  it("draws one line per marker in the visible range and skips the rest", () => {
    render(<UPlotChart options={options} data={first} markerColours={colours} markers={[...inRange, { tick: 500, kind: "choice", text: "later" }]} />);
    const { chart, ctx } = fakeChart();

    drawHook()(chart);

    expect(ctx.moveTo.mock.calls).toEqual([
      [20, 0],
      [70, 0],
    ]);
    expect(ctx.stroke).toHaveBeenCalledTimes(2);
  });

  it("draws the new markers after a re-render, without recreating the chart", () => {
    const { rerender } = render(<UPlotChart options={options} data={first} markerColours={colours} markers={inRange} />);
    rerender(<UPlotChart options={options} data={second} markerColours={colours} markers={[{ tick: 40, kind: "incident", text: "new" }]} />);
    const { chart, ctx } = fakeChart();

    drawHook()(chart);

    expect(uPlotMock.constructor).toHaveBeenCalledTimes(1);
    expect(ctx.moveTo.mock.calls).toEqual([[40, 0]]);
  });

  it("draws markers in their colours, and recreates the chart when the colours change", () => {
    const { rerender } = render(<UPlotChart options={options} data={first} markerColours={colours} markers={inRange} />);
    const styles = () => {
      const { chart, ctx } = fakeChart();
      const seen: string[] = [];
      ctx.stroke.mockImplementation(() => seen.push(ctx.strokeStyle));
      drawHook()(chart);
      return seen;
    };
    expect(styles()).toEqual(["#aa0000", "#00aa00"]);

    // An equal but new object counts as a change, so callers memoise it.
    rerender(<UPlotChart options={options} data={first} markerColours={{ incident: "#0000aa", choice: "#aaaa00" }} markers={inRange} />);
    expect(uPlotMock.constructor).toHaveBeenCalledTimes(2);
    expect(uPlotMock.instances[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(styles()).toEqual(["#0000aa", "#aaaa00"]);
  });
});
