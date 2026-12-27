// The headline numbers for the latest tick: p99 latency, error rate,
// throughput and illustrative monthly cost. Pure: no React, no engine call.
//
// They are measurements, not scores (CLAUDE.md: a simulator, not a game), so
// a tile only gets a warning where a fixed line exists to compare against:
// - p99 latency over the latency target, or requests offered but none
//   completed (nobody got a timely answer, as the run summary counts it);
// - an error rate above zero (user-facing failures above the rounding
//   residue, NEGLIGIBLE_RPS).
// Throughput and cost have no status: there is no honest threshold for them.
// A warning always comes with text (`detail`), never colour alone.
//
// Latency and error rate follow the graphs' and the run summary's rules
// (../metricsRules.ts): latency has no value when nothing completed in the
// tick (the engine reports 0 ms then), and the error rate has none when
// nothing finished (it reports 0% then). Showing 0 would look healthy at the
// worst moment.

import type { TickMetrics } from "../../engine/index.ts";
import { formatCount, formatDollars, formatRate, NEGLIGIBLE_RPS } from "../format.ts";
import { hasCompleted, hasFinished } from "../metricsRules.ts";

export type StatId = "latency" | "errorRate" | "throughput" | "cost";

export type StatStatus = "normal" | "warning";

export interface StatTile {
  readonly id: StatId;
  /** The tile's name, e.g. "p99 latency". */
  readonly label: string;
  /** The raw number, or undefined before the first tick or when there is none to show. */
  readonly value: number | undefined;
  /** The value formatted for display: "3,008", "<0.1", "$414", or "–" when value is undefined. */
  readonly display: string;
  /** Shown after the number: "ms", "%", "rps" or "a month". */
  readonly unit: string;
  /** The small line under the number: the target, the offered rate, or the warning text. */
  readonly detail: string;
  readonly status: StatStatus;
}

/** Shown in place of a number that does not exist (yet). */
export const NO_VALUE = "–";

/** A rate with rounding residue counted as 0, as in the run summary. */
function rate(rps: number): number {
  return rps < NEGLIGIBLE_RPS ? 0 : rps;
}

/**
 * p99 in whole ms, except just over the target: 500.4 would round to "500"
 * next to a warning, so it keeps one decimal there.
 */
function formatP99(p99Ms: number, latencyTargetMs: number): string {
  if (p99Ms > latencyTargetMs && Math.round(p99Ms) <= latencyTargetMs) {
    return p99Ms.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }
  return formatCount(p99Ms);
}

function latencyTile(latest: TickMetrics | undefined, latencyTargetMs: number): StatTile {
  const target = `${formatCount(latencyTargetMs)} ms`;
  const tile = { id: "latency", label: "p99 latency", unit: "ms" } as const;
  const noValue = { ...tile, value: undefined, display: NO_VALUE };

  if (latest === undefined) return { ...noValue, detail: `target ${target}`, status: "normal" };
  if (!hasCompleted(latest)) {
    // Requests were offered and none got an answer: over the target, as the
    // run summary counts such a tick. With no traffic there is nothing to judge.
    return latest.offeredRps.total >= NEGLIGIBLE_RPS
      ? { ...noValue, detail: `nothing completed: over the ${target} target`, status: "warning" }
      : { ...noValue, detail: "no traffic this tick", status: "normal" };
  }

  const p99 = latest.latency.p99Ms;
  const overTarget = p99 > latencyTargetMs;
  return {
    ...tile,
    value: p99,
    display: formatP99(p99, latencyTargetMs),
    detail: overTarget ? `over the ${target} target` : `target ${target}`,
    status: overTarget ? "warning" : "normal",
  };
}

function errorRateTile(latest: TickMetrics | undefined): StatTile {
  const tile = { id: "errorRate", label: "Error rate", unit: "%", status: "normal" } as const;
  const noValue = { ...tile, value: undefined, display: NO_VALUE };

  if (latest === undefined) return { ...noValue, detail: "of finished requests" };
  if (!hasFinished(latest)) {
    // Every failure may be waiting to be retried; say how many, since 0% would look healthy.
    const waiting = latest.pendingRetryRps;
    if (waiting < NEGLIGIBLE_RPS) return { ...noValue, detail: "nothing finished this tick" };
    return { ...noValue, detail: `nothing finished; ${formatRate(waiting)} rps waiting to retry` };
  }

  // A failed rate below NEGLIGIBLE_RPS is rounding residue, not a failure, so it reads as 0.
  const failing = latest.failedRps >= NEGLIGIBLE_RPS;
  const percent = failing ? latest.errorRate * 100 : 0;
  return {
    ...tile,
    value: percent,
    display: formatRate(percent),
    detail: failing ? "of finished requests failed" : "of finished requests",
    status: failing ? "warning" : "normal",
  };
}

function throughputTile(latest: TickMetrics | undefined): StatTile {
  // Completed can be above offered while a backlog drains (requests queued in
  // earlier ticks finish now), so "1,200 of 1,000 offered" is a real reading.
  const completed = latest === undefined ? undefined : rate(latest.completedRps);
  const offered = latest === undefined ? NO_VALUE : formatRate(rate(latest.offeredRps.total));
  return {
    id: "throughput",
    label: "Throughput",
    value: completed,
    display: completed === undefined ? NO_VALUE : formatRate(completed),
    unit: "rps",
    detail: `of ${offered} offered`,
    status: "normal",
  };
}

function costTile(latest: TickMetrics | undefined): StatTile {
  const cost = latest?.monthlyCostUsd;
  return {
    id: "cost",
    label: "Monthly cost",
    value: cost,
    display: cost === undefined ? NO_VALUE : formatDollars(cost),
    unit: "a month",
    detail: "illustrative, USD",
    status: "normal",
  };
}

/**
 * The four tiles for the latest tick's metrics, in display order: p99
 * latency, error rate, throughput, monthly cost. `latest` is undefined before
 * the first tick; `latencyTargetMs` is the line p99 is compared with.
 */
export function currentStats(latest: TickMetrics | undefined, latencyTargetMs: number): readonly StatTile[] {
  return [latencyTile(latest, latencyTargetMs), errorRateTile(latest), throughputTile(latest), costTile(latest)];
}
