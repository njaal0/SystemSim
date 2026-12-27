// The four live graphs: latency, error rate, throughput and monthly cost.
//
// The chart options and marker colours are memoised on the time label and
// the theme, so the charts are created once (and again only if one of those
// changes) and then only receive new data each tick (see UPlotChart). A
// theme change rebuilds them, because uPlot draws on a canvas with colours
// fixed at creation.

import { useMemo } from "react";
import uPlot from "uplot";

import type { TickMetrics } from "../../engine/index.ts";
import { LATENCY_TARGET_MS } from "../../scenarios/index.ts";
import { formatRps } from "../format.ts";
import { costData, errorRateData, latencyData, markersFrom, throughputData } from "./chartData.ts";
import type { Theme } from "../tokens.ts";
import { chartColours, type ChartColours } from "./colours.ts";
import { UPlotChart, type UPlotChartProps } from "./UPlotChart.tsx";
import "./MetricsCharts.css";

export interface MetricsChartsProps {
  /**
   * One TickMetrics per tick run so far, oldest first, as returned in the
   * engine's `ticked` events. May be empty before the first tick.
   */
  readonly history: readonly TickMetrics[];
  /**
   * The x axis label. Defaults to "Simulated time (s)", which fits scenarios
   * where a tick is one second. Pass another label when the scenario's ticks
   * stand for more real time (`ScenarioSummary.compressedTime`, e.g. Growing
   * pains). Changing it recreates the charts, so keep it stable.
   */
  readonly timeLabel?: string;
  /** The page's theme, whose colours the lines, axes and markers take. Changing it recreates the charts. */
  readonly theme: Theme;
}

const DEFAULT_TIME_LABEL = "Simulated time (s)";

type ChartOptions = UPlotChartProps["options"];

/**
 * The lowest top a y scale gets, in the chart's unit (ms, %, rps, USD).
 *
 * Without it, a tiny maximum becomes the whole scale. The engine can report
 * floating-point residue instead of an exact 0 (e.g. an error rate of
 * 1e-17 %), and a scale from 0 to 1.1e-17 drew that flat zero line at the top
 * of the plot, like a real failure, with every axis label rounded to "0".
 * From 0 to at least 1, uPlot's labels (0, 0.2, 0.4, ...) are readable and a
 * near-zero value sits on the zero line.
 */
const MIN_SCALE_TOP = 1;

/**
 * y scales start at 0, so a small change does not look like a big one, and
 * go 10% above the highest value, but never below MIN_SCALE_TOP.
 */
const fromZero: uPlot.Range.Function = (_chart, _min, max) => [
  0,
  Number.isFinite(max) ? Math.max(max * 1.1, MIN_SCALE_TOP) : MIN_SCALE_TOP,
];

/** Like fromZero, but never above 100, so a full failure does not show 110%. */
const percentFromZero: uPlot.Range.Function = (chart, min, max, scaleKey) => {
  const [low, high] = fromZero(chart, min, max, scaleKey);
  return [low, Math.min(high ?? 1, 100)];
};

/** Formats a legend value, with a dash for a gap. */
function format(unit: string, digits = 0) {
  return (_chart: uPlot, value: number | null) => (value == null ? "–" : `${value.toFixed(digits)} ${unit}`);
}

/**
 * Formats a rate in the legend the same way as the diagram ("20K rps"), with
 * a dash for a gap. The axis tick labels keep uPlot's own format.
 */
function rateLegend(_chart: uPlot, value: number | null): string {
  return value == null ? "–" : formatRps(value);
}

/**
 * A dash pattern in canvas pixels. uPlot passes `series.dash` to the canvas
 * without scaling it for the pixel ratio, so unscaled dashes look solid on
 * high-density screens.
 */
function dash(...lengths: number[]): number[] {
  return lengths.map((length) => length * uPlot.pxRatio);
}

/** Options every chart shares, plus its own y axis label, y range and series. */
function chartOptions(
  colours: ChartColours,
  timeLabel: string,
  yLabel: string,
  series: uPlot.Series[],
  range: uPlot.Range.Function = fromZero,
): ChartOptions {
  const axis = { stroke: colours.axis, grid: { stroke: colours.grid }, ticks: { stroke: colours.grid } };
  return {
    // The x values are ticks, not Unix timestamps.
    scales: { x: { time: false }, y: { range } },
    axes: [
      { ...axis, label: timeLabel },
      { ...axis, label: yLabel, size: 60 },
    ],
    series: [{ label: "Tick", value: (_chart, value: number | null) => (value == null ? "–" : String(value)) }, ...series],
    cursor: { drag: { x: false, y: false } },
  };
}

/** The options for the four charts, in the order they are drawn, and the markers' colours they share. */
function allOptions(timeLabel: string, theme: Theme) {
  const colours = chartColours(theme);
  return {
    markerColours: { incident: colours.incident, choice: colours.choice },
    latency: chartOptions(colours, timeLabel, "Latency (ms)", [
      { label: "p50", stroke: colours.blue, width: 2, value: format("ms") },
      { label: "p99", stroke: colours.vermillion, width: 2, dash: dash(8, 3), value: format("ms") },
      {
        label: `Target (${LATENCY_TARGET_MS} ms)`,
        stroke: colours.grey,
        width: 1,
        dash: dash(3, 3),
        value: format("ms"),
      },
    ]),
    errorRate: chartOptions(
      colours,
      timeLabel,
      "Errors (%)",
      [{ label: "Error rate", stroke: colours.vermillion, width: 2, value: format("%", 1) }],
      percentFromZero,
    ),
    throughput: chartOptions(colours, timeLabel, "Requests per second", [
      { label: "Offered", stroke: colours.grey, width: 1, dash: dash(3, 3), value: rateLegend },
      { label: "Completed", stroke: colours.blue, width: 2, value: rateLegend },
      { label: "Failed", stroke: colours.vermillion, width: 2, dash: dash(8, 3), value: rateLegend },
      { label: "Waiting to retry", stroke: colours.black, width: 2, dash: dash(10, 3, 2, 3), value: rateLegend },
    ]),
    cost: chartOptions(colours, timeLabel, "USD per month", [
      // The only line on its chart, so the accent, like the other main lines.
      { label: "Monthly cost", stroke: colours.blue, width: 2, value: format("USD") },
    ]),
  };
}

export function MetricsCharts({ history, timeLabel = DEFAULT_TIME_LABEL, theme }: MetricsChartsProps) {
  // Recreated only when the label or the theme changes, never per tick.
  const options = useMemo(() => allOptions(timeLabel, theme), [timeLabel, theme]);

  // The arrays are rebuilt only when the history changes.
  const charts = useMemo(
    () => ({
      latency: latencyData(history),
      errorRate: errorRateData(history),
      throughput: throughputData(history),
      cost: costData(history),
      markers: markersFrom(history),
    }),
    [history],
  );

  return (
    <div className="metrics-charts">
      <p className="metrics-charts__key">
        Vertical lines mark <span className="metrics-charts__incident">incidents (dashed)</span> and{" "}
        <span className="metrics-charts__choice">choices (dotted)</span>.
      </p>

      <figure className="metrics-charts__chart">
        <h3>End-to-end latency</h3>
        <UPlotChart
          options={options.latency}
          data={charts.latency}
          markers={charts.markers}
          markerColours={options.markerColours}
        />
        <figcaption>
          Successful requests only. A gap means nothing completed in that tick. Each server’s latency is capped at
          its timeout, and a retried request adds one second per retry, so a high, flat p99 means the system is
          saturated, not stable.
        </figcaption>
      </figure>

      <figure className="metrics-charts__chart">
        <h3>Error rate</h3>
        <UPlotChart
          options={options.errorRate}
          data={charts.errorRate}
          markers={charts.markers}
          markerColours={options.markerColours}
        />
        <figcaption>
          Requests that failed for good, as a share of all that finished. A gap means nothing finished in that tick.
          Requests still queued or waiting to retry are not yet errors, so 0% does not by itself mean healthy.
        </figcaption>
      </figure>

      <figure className="metrics-charts__chart">
        <h3>Throughput</h3>
        <UPlotChart
          options={options.throughput}
          data={charts.throughput}
          markers={charts.markers}
          markerColours={options.markerColours}
        />
        <figcaption>
          Offered by users, completed, failed and waiting to retry, in requests per second. Offered minus completed
          and failed is still queued or waiting to retry. Completed can exceed offered while a backlog drains.
        </figcaption>
      </figure>

      <figure className="metrics-charts__chart">
        <h3>Monthly cost (illustrative)</h3>
        <UPlotChart
          options={options.cost}
          data={charts.cost}
          markers={charts.markers}
          markerColours={options.markerColours}
        />
        <figcaption>Illustrative prices, not quotes from a provider.</figcaption>
      </figure>
    </div>
  );
}
