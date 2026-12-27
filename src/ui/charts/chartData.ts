// Pure functions that turn the metrics history into chart data.
//
// No uPlot and no DOM here, so they can be tested in isolation. Each function
// returns uPlot's "aligned data" shape: the first array holds the x values,
// and every following array holds one series with one value per x value.
// The x axis is the tick. The engine models a tick as one second, but a
// scenario may say its ticks stand for more real time (compressedTime), so
// the axis label is chosen by the caller (MetricsCharts' timeLabel).

import type { TickMetrics } from "../../engine/index.ts";
import { LATENCY_TARGET_MS } from "../../scenarios/index.ts";
import { NEGLIGIBLE_RPS } from "../format.ts";

/**
 * `[xs, ...series]`. A null value is a gap: uPlot leaves the line out there.
 * Assignable to uPlot's `AlignedData`.
 */
export type ChartData = [xs: number[], ...series: (number | null)[][]];

/** A vertical line on the time axis for something that happened at a tick. */
export interface ChartMarker {
  readonly tick: number;
  readonly kind: "incident" | "choice";
  readonly text: string;
}

function ticks(history: readonly TickMetrics[]): number[] {
  return history.map((metrics) => metrics.tick);
}

/**
 * End-to-end latency in ms: `[ticks, p50, p99, target]`.
 *
 * Latency covers successful requests only (ADR 0004), and the engine reports
 * 0 ms when nothing completed. Drawn as 0, that tick would look like perfect
 * latency at the worst moment, so it becomes a gap (null) instead. A completed
 * rate below NEGLIGIBLE_RPS is rounding residue and counts as nothing, as in
 * the run summary.
 *
 * The target is a constant series at LATENCY_TARGET_MS, so p99 can be read
 * against it. The engine caps each node's latency at that node's timeout, and
 * end-to-end p99 is the sum of the node p99s along a path plus one tick
 * (1000 ms) per retry (ADR 0004). So p99 can sit above any single timeout
 * (about 3000 ms in Cold cache, with a 2000 ms database timeout), and a high,
 * flat p99 means the system is saturated, not stable.
 */
export function latencyData(history: readonly TickMetrics[]): ChartData {
  const completed = (metrics: TickMetrics) => metrics.completedRps >= NEGLIGIBLE_RPS;
  return [
    ticks(history),
    history.map((metrics) => (completed(metrics) ? metrics.latency.p50Ms : null)),
    history.map((metrics) => (completed(metrics) ? metrics.latency.p99Ms : null)),
    history.map(() => LATENCY_TARGET_MS),
  ];
}

/**
 * User-facing error rate in percent (0–100): `[ticks, errorRate]`.
 *
 * The engine reports an error rate of 0 when nothing finished (neither
 * completed nor failed), for example when every failure is waiting to be
 * retried. Drawn as 0%, that tick would look healthy during an outage, so it
 * becomes a gap (null) instead, the same rule as for latency.
 */
export function errorRateData(history: readonly TickMetrics[]): ChartData {
  const finished = (metrics: TickMetrics) => metrics.completedRps + metrics.failedRps >= NEGLIGIBLE_RPS;
  return [ticks(history), history.map((metrics) => (finished(metrics) ? metrics.errorRate * 100 : null))];
}

/**
 * Throughput in requests per second:
 * `[ticks, offered, completed, failed, waitingToRetry]`.
 * Rates rather than totals, so compressed time (Growing pains) still reads
 * correctly.
 *
 * Offered minus completed and failed is still queued or waiting to retry.
 * Waiting to retry (pendingRetryRps) is drawn as its own line, because
 * neither completed nor failed shows it: during an outage behind retries
 * both can be low while this is high. Completed can exceed offered while a
 * backlog drains.
 */
export function throughputData(history: readonly TickMetrics[]): ChartData {
  return [
    ticks(history),
    history.map((metrics) => metrics.offeredRps.total),
    history.map((metrics) => metrics.completedRps),
    history.map((metrics) => metrics.failedRps),
    history.map((metrics) => metrics.pendingRetryRps),
  ];
}

/** Illustrative monthly cost in USD: `[ticks, cost]`. */
export function costData(history: readonly TickMetrics[]): ChartData {
  return [ticks(history), history.map((metrics) => metrics.monthlyCostUsd)];
}

/**
 * The incidents and choices in the history, with the tick they happened at.
 * An incident that changed nothing is left out: it is only in the event log.
 */
export function markersFrom(history: readonly TickMetrics[]): ChartMarker[] {
  const markers: ChartMarker[] = [];
  for (const metrics of history) {
    for (const event of metrics.events) {
      if (event.noEffect === true) continue;
      if (event.kind === "incident" || event.kind === "choice") {
        markers.push({ tick: metrics.tick, kind: event.kind, text: event.text });
      }
    }
  }
  return markers;
}
