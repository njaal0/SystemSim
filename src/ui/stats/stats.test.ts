import { describe, expect, it } from "vitest";

import type { TickMetrics } from "../../engine/index.ts";
import { NEGLIGIBLE_RPS } from "../format.ts";
import { hasCompleted } from "../metricsRules.ts";
import { runScenario } from "../testRuns.ts";
import { currentStats, type StatId, type StatTile } from "./stats.ts";

const TARGET_MS = 500;

/** A real tick from Cold cache, with the fields a test cares about replaced. */
const realTick = runScenario("cold-cache", 1).metrics;
function tick(overrides: Partial<TickMetrics>): TickMetrics {
  if (realTick === undefined) throw new Error("no tick ran");
  return { ...realTick, ...overrides };
}

function tile(tiles: readonly StatTile[], id: StatId): StatTile {
  const found = tiles.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no ${id} tile`);
  return found;
}

const steady = tick({
  offeredRps: { total: 1000, read: 900, write: 100 },
  completedRps: 990,
  failedRps: 10,
  pendingRetryRps: 0,
  errorRate: 10 / 1000,
  latency: { p50Ms: 40, p99Ms: 180.4 },
  monthlyCostUsd: 414.3,
});

describe("currentStats", () => {
  it("lists p99 latency, error rate, throughput and cost, in that order", () => {
    expect(currentStats(steady, TARGET_MS).map((candidate) => candidate.label)).toEqual([
      "p99 latency",
      "Error rate",
      "Throughput",
      "Monthly cost",
    ]);
  });

  it("has no values before the first tick", () => {
    const tiles = currentStats(undefined, TARGET_MS);
    for (const candidate of tiles) {
      expect(candidate.value).toBeUndefined();
      expect(candidate.display).toBe("–");
      expect(candidate.status).toBe("normal");
    }
    expect(tile(tiles, "latency").detail).toBe("target 500 ms");
    expect(tile(tiles, "throughput").detail).toBe("of – offered");
  });

  it("shows the latest tick's numbers with their units", () => {
    const tiles = currentStats(steady, TARGET_MS);
    expect(tile(tiles, "latency")).toMatchObject({ value: 180.4, display: "180", unit: "ms", detail: "target 500 ms" });
    expect(tile(tiles, "errorRate")).toMatchObject({ value: 1, display: "1", unit: "%" });
    expect(tile(tiles, "throughput")).toMatchObject({ value: 990, display: "990", unit: "rps" });
    expect(tile(tiles, "cost")).toMatchObject({
      value: 414.3,
      display: "$414",
      unit: "a month",
      detail: "illustrative, USD",
    });
  });

  it("gives the offered rate as context for throughput", () => {
    const busy = tick({ ...steady, offeredRps: { total: 12_345, read: 12_000, write: 345 }, completedRps: 1234.5 });
    expect(tile(currentStats(busy, TARGET_MS), "throughput")).toMatchObject({
      display: "1,235",
      detail: "of 12.3K offered",
    });
    expect(tile(currentStats(steady, TARGET_MS), "throughput").detail).toBe("of 1,000 offered");
  });

  it("shows completed above offered while a backlog drains", () => {
    // Requests queued in earlier ticks finish now, on top of this tick's.
    const draining = tick({ ...steady, completedRps: 1200, failedRps: 0, errorRate: 0 });
    expect(tile(currentStats(draining, TARGET_MS), "throughput")).toMatchObject({
      value: 1200,
      display: "1,200",
      detail: "of 1,000 offered",
    });
  });

  it("marks p99 over the target with a warning and text, using the target it was given", () => {
    const slow = tick({ ...steady, latency: { p50Ms: 900, p99Ms: 3008 } });
    expect(tile(currentStats(slow, TARGET_MS), "latency")).toMatchObject({
      display: "3,008",
      status: "warning",
      detail: "over the 500 ms target",
    });
    expect(tile(currentStats(slow, 4000), "latency")).toMatchObject({ status: "normal", detail: "target 4,000 ms" });
  });

  it("does not warn when p99 is exactly at the target", () => {
    const atTarget = tick({ ...steady, latency: { p50Ms: 100, p99Ms: TARGET_MS } });
    expect(tile(currentStats(atTarget, TARGET_MS), "latency").status).toBe("normal");
  });

  it("keeps one decimal when p99 is just over the target, so it does not read as the target", () => {
    const justOver = tick({ ...steady, latency: { p50Ms: 100, p99Ms: 500.4 } });
    expect(tile(currentStats(justOver, TARGET_MS), "latency")).toMatchObject({
      value: 500.4,
      display: "500.4",
      status: "warning",
      detail: "over the 500 ms target",
    });
    const wellOver = tick({ ...steady, latency: { p50Ms: 100, p99Ms: 500.6 } });
    expect(tile(currentStats(wellOver, TARGET_MS), "latency").display).toBe("501");
  });

  it("warns when requests were offered but nothing completed, instead of showing the engine's 0 ms", () => {
    const nothingDone = { completedRps: 0, failedRps: 0, errorRate: 0, latency: { p50Ms: 0, p99Ms: 0 } };
    const stuck = tick({ ...steady, ...nothingDone, pendingRetryRps: 0 });
    const tiles = currentStats(stuck, TARGET_MS);
    // As in the run summary: nobody got a timely answer, so the tick is over the target.
    expect(tile(tiles, "latency")).toMatchObject({
      value: undefined,
      display: "–",
      status: "warning",
      detail: "nothing completed: over the 500 ms target",
    });
    expect(tile(currentStats(stuck, 4000), "latency").detail).toBe("nothing completed: over the 4,000 ms target");
    // Nothing finished either, so 0% would look healthy; the tile has no value and no warning.
    expect(tile(tiles, "errorRate")).toMatchObject({
      value: undefined,
      display: "–",
      status: "normal",
      detail: "nothing finished this tick",
    });
    expect(tile(tiles, "throughput")).toMatchObject({ value: 0, display: "0", detail: "of 1,000 offered" });
  });

  it("does not warn about latency when there was no traffic at all", () => {
    const idle = tick({
      ...steady,
      offeredRps: { total: 0, read: 0, write: 0 },
      completedRps: 0,
      failedRps: 0,
      errorRate: 0,
      latency: { p50Ms: 0, p99Ms: 0 },
    });
    const tiles = currentStats(idle, TARGET_MS);
    expect(tile(tiles, "latency")).toMatchObject({ display: "–", status: "normal", detail: "no traffic this tick" });
    expect(tile(tiles, "errorRate")).toMatchObject({
      display: "–",
      status: "normal",
      detail: "nothing finished this tick",
    });
  });

  it("says how many requests are waiting to retry when nothing finished", () => {
    const nothingDone = { completedRps: 0, failedRps: 0, errorRate: 0, latency: { p50Ms: 0, p99Ms: 0 } };
    const retrying = tick({ ...steady, ...nothingDone, pendingRetryRps: 1234.5 });
    expect(tile(currentStats(retrying, TARGET_MS), "errorRate")).toMatchObject({
      value: undefined,
      display: "–",
      status: "normal",
      detail: "nothing finished; 1,235 rps waiting to retry",
    });
    // A residue waiting to retry is nothing.
    const residue = tick({ ...steady, ...nothingDone, pendingRetryRps: 1e-16 });
    expect(tile(currentStats(residue, TARGET_MS), "errorRate").detail).toBe("nothing finished this tick");
  });

  it("shows a 100% error rate when everything that finished failed", () => {
    const failing = tick({ ...steady, completedRps: 0, failedRps: 1000, errorRate: 1, latency: { p50Ms: 0, p99Ms: 0 } });
    const tiles = currentStats(failing, TARGET_MS);
    expect(tile(tiles, "latency")).toMatchObject({ display: "–", status: "warning" });
    expect(tile(tiles, "errorRate")).toMatchObject({
      value: 100,
      display: "100",
      status: "warning",
      detail: "of finished requests failed",
    });
  });

  it("warns about any failing requests, with text, and shows tiny shares as <0.1", () => {
    const fewFailures = tick({ ...steady, completedRps: 9999, failedRps: 1, errorRate: 1 / 10_000 });
    expect(tile(currentStats(fewFailures, TARGET_MS), "errorRate")).toMatchObject({
      display: "<0.1",
      status: "warning",
      detail: "of finished requests failed",
    });
  });

  it("does not warn when no requests fail", () => {
    const healthy = tick({ ...steady, completedRps: 1000, failedRps: 0, errorRate: 0 });
    expect(tile(currentStats(healthy, TARGET_MS), "errorRate")).toMatchObject({
      value: 0,
      display: "0",
      status: "normal",
      detail: "of finished requests",
    });
  });

  it("counts rounding residues as zero, as the graphs and run summary do", () => {
    const residue = tick({
      ...steady,
      offeredRps: { total: 1e-16, read: 1e-16, write: 0 },
      completedRps: 1e-16,
      failedRps: 1e-16,
      errorRate: 0.5,
      latency: { p50Ms: 12, p99Ms: 900 },
    });
    const tiles = currentStats(residue, TARGET_MS);
    // Nothing was offered, completed or finished, so there is no latency or error rate to show.
    expect(tile(tiles, "latency")).toMatchObject({ display: "–", status: "normal", detail: "no traffic this tick" });
    expect(tile(tiles, "errorRate")).toMatchObject({ display: "–", status: "normal" });
    expect(tile(tiles, "throughput")).toMatchObject({ value: 0, display: "0", detail: "of 0 offered" });

    // A residue of failures next to real completions is not a failure.
    const failedResidue = tick({ ...steady, completedRps: 1000, failedRps: 1e-16, errorRate: 1e-19 });
    expect(tile(currentStats(failedResidue, TARGET_MS), "errorRate")).toMatchObject({
      value: 0,
      display: "0",
      status: "normal",
    });
  });

  it("gives throughput and cost no status", () => {
    const outage = tick({ ...steady, completedRps: 0, failedRps: 1000, errorRate: 1, monthlyCostUsd: 99_999 });
    const tiles = currentStats(outage, TARGET_MS);
    expect(tile(tiles, "throughput").status).toBe("normal");
    expect(tile(tiles, "cost").status).toBe("normal");
  });

  it("matches a real run's latest tick", () => {
    const latest = runScenario("cold-cache", 120).metrics;
    if (latest === undefined) throw new Error("no tick ran");
    const tiles = currentStats(latest, TARGET_MS);
    // Tick 120 has completions and real failures, so both tiles show the engine's numbers.
    expect(hasCompleted(latest)).toBe(true);
    expect(latest.failedRps).toBeGreaterThanOrEqual(NEGLIGIBLE_RPS);
    expect(tile(tiles, "latency").value).toBe(latest.latency.p99Ms);
    expect(tile(tiles, "errorRate").value).toBe(latest.errorRate * 100);
    expect(tile(tiles, "throughput").value).toBe(latest.completedRps);
    expect(tile(tiles, "cost").value).toBe(latest.monthlyCostUsd);
  });
});
