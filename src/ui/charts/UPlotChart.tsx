// A small React wrapper around one uPlot chart.
//
// uPlot draws on a canvas and keeps its own state, so React only manages its
// life cycle: create it once, push new data into it, resize it with its
// container and destroy it on unmount.

import { useEffect, useRef } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";

import type { ChartData, ChartMarker } from "./chartData.ts";

/** Used until the container has a measurable width (and in jsdom). */
const FALLBACK_WIDTH = 600;

/** One shared empty list, so the default does not change on every render. */
const NO_MARKERS: readonly ChartMarker[] = [];

/** The colours the marker lines are drawn in, by kind. */
export interface MarkerColours {
  readonly incident: string;
  readonly choice: string;
}

export interface UPlotChartProps {
  /**
   * uPlot options without the size, which the wrapper sets from the
   * container. Changing the options object recreates the chart, so pass a
   * stable object (a module constant or a memoised value).
   */
  readonly options: Omit<uPlot.Options, "width" | "height">;
  /** `[xs, ...series]`, one value per x in each series. Updated with setData. */
  readonly data: ChartData;
  /** Drawn as vertical lines at their tick: dashed for incidents, dotted for choices. */
  readonly markers?: readonly ChartMarker[];
  /**
   * The markers' colours. Like the options, changing the object recreates
   * the chart (the canvas keeps the colours it was drawn with), so pass a
   * stable one.
   */
  readonly markerColours: MarkerColours;
  /** Plot height in CSS pixels. */
  readonly height?: number;
}

export function UPlotChart({ options, data, markers = NO_MARKERS, markerColours, height = 200 }: UPlotChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<uPlot | null>(null);
  // The chart reads the latest data and markers through refs, so creating it
  // does not depend on them and a new tick never recreates it.
  const dataRef = useRef(data);
  const markersRef = useRef(markers);

  // Create the chart when the options, marker colours or height change;
  // destroy it on unmount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = () => container.clientWidth || FALLBACK_WIDTH;
    const chart = new uPlot(
      {
        ...options,
        width: width(),
        height,
        plugins: [...(options.plugins ?? []), markersPlugin(() => markersRef.current, markerColours)],
      },
      dataRef.current,
      container,
    );
    chartRef.current = chart;

    // Older browsers and jsdom have no ResizeObserver: keep the first width.
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        chart.setSize({ width: width(), height });
      });
      observer.observe(container);
    }

    return () => {
      observer?.disconnect();
      chart.destroy();
      chartRef.current = null;
    };
  }, [options, markerColours, height]);

  // New data (and with it, new markers): update the existing chart. setData
  // redraws, and the draw hook then reads the new markers.
  useEffect(() => {
    dataRef.current = data;
    markersRef.current = markers;
    chartRef.current?.setData(data);
  }, [data, markers]);

  return <div ref={containerRef} className="uplot-chart" />;
}

/**
 * A uPlot plugin that draws a vertical line at each marker's tick, after the
 * series are drawn. Markers outside the visible x range are skipped.
 */
function markersPlugin(getMarkers: () => readonly ChartMarker[], colours: MarkerColours): uPlot.Plugin {
  return {
    hooks: {
      draw: (chart) => {
        const { ctx, bbox } = chart;
        ctx.save();
        // uPlot's pixel ratio, the same one it sized the canvas with.
        const ratio = uPlot.pxRatio;
        ctx.lineWidth = 1.5 * ratio;
        for (const marker of getMarkers()) {
          // Canvas pixels (third argument), the same units as bbox.
          const x = chart.valToPos(marker.tick, "x", true);
          if (x < bbox.left || x > bbox.left + bbox.width) continue;

          const isIncident = marker.kind === "incident";
          ctx.strokeStyle = isIncident ? colours.incident : colours.choice;
          ctx.setLineDash((isIncident ? [6, 4] : [2, 3]).map((length) => length * ratio));
          ctx.beginPath();
          ctx.moveTo(x, bbox.top);
          ctx.lineTo(x, bbox.top + bbox.height);
          ctx.stroke();
        }
        ctx.restore();
      },
    },
  };
}
