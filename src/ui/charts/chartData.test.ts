import { describe, expect, it } from "vitest";

import type { TickMetrics } from "../../engine/index.ts";
import { LATENCY_TARGET_MS } from "../../scenarios/index.ts";
import { NEGLIGIBLE_RPS } from "../format.ts";
import { runScenario } from "../testRuns.ts";
import { costData, errorRateData, latencyData, markersFrom, throughputData } from "./chartData.ts";

// Past tick 60, where the cache crashes, with a choice at tick 70.
const { history } = runScenario("cold-cache", 80, [{ type: "choose", choiceId: "upgradeDatabase" }], 70);

describe("chart data", () => {
  const all = { latencyData, errorRateData, throughputData, costData };

  it.each(Object.entries(all))("%s has one value per tick in every series, with the ticks as x", (_name, toData) => {
    const [xs, ...series] = toData(history);

    expect(history).toHaveLength(80);
    expect(xs).toEqual(history.map((metrics) => metrics.tick));
    for (const values of series) expect(values).toHaveLength(history.length);
  });

  it.each(Object.entries(all))("%s gives empty series for an empty history", (_name, toData) => {
    for (const values of toData([])) expect(values).toEqual([]);
  });

  it("plots the latency target as a constant line at 500 ms", () => {
    const [, , , target] = latencyData(history);

    expect(LATENCY_TARGET_MS).toBe(500);
    expect(target).toEqual(history.map(() => 500));
  });

  it("plots p50 and p99 from the end-to-end latency", () => {
    const [, p50, p99] = latencyData(history);

    expect(p50).toEqual(history.map((metrics) => metrics.latency.p50Ms));
    expect(p99).toEqual(history.map((metrics) => metrics.latency.p99Ms));
  });

  it("shows a tick where nothing completed as a gap, not as 0 ms", () => {
    // The engine reports 0 ms latency when nothing completed (ADR 0004).
    const real = history[0]!;
    const nothingCompleted: TickMetrics = { ...real, tick: 1, completedRps: 0, latency: { p50Ms: 0, p99Ms: 0 } };

    const [xs, p50, p99, target] = latencyData([real, nothingCompleted]);

    expect(xs).toEqual([real.tick, 1]);
    expect(p50).toEqual([real.latency.p50Ms, null]);
    expect(p99).toEqual([real.latency.p99Ms, null]);
    expect(target).toEqual([500, 500]);
  });

  it("treats a completed rate below NEGLIGIBLE_RPS as nothing completed, as the run summary does", () => {
    const real = history[0]!;
    const residue: TickMetrics = { ...real, tick: 1, completedRps: 1e-16, latency: { p50Ms: 0, p99Ms: 0 } };
    const atThreshold: TickMetrics = { ...real, tick: 2, completedRps: NEGLIGIBLE_RPS };

    const [, p50] = latencyData([real, residue, atThreshold]);

    expect(p50).toEqual([real.latency.p50Ms, null, real.latency.p50Ms]);
  });

  it("gives the error rate in percent", () => {
    const [, errorRate = []] = errorRateData(history);

    expect(history.some((metrics) => metrics.errorRate > 0)).toBe(true);
    expect(history.every((metrics) => metrics.completedRps + metrics.failedRps > 0)).toBe(true);
    expect(errorRate).toEqual(history.map((metrics) => metrics.errorRate * 100));
    for (const value of errorRate) expect(value).toBeLessThanOrEqual(100);
  });

  it("shows a tick where nothing finished as an error-rate gap, not as 0%", () => {
    // The engine reports errorRate 0 when nothing completed or failed, even
    // when every failure is waiting to be retried.
    const real = history[0]!;
    const nothingFinished: TickMetrics = {
      ...real,
      tick: 1,
      completedRps: 0,
      failedRps: 0,
      pendingRetryRps: 500,
      errorRate: 0,
    };

    const [xs, errorRate] = errorRateData([real, nothingFinished]);

    expect(xs).toEqual([real.tick, 1]);
    expect(errorRate).toEqual([real.errorRate * 100, null]);
  });

  it("treats finished rates below NEGLIGIBLE_RPS as nothing finished", () => {
    const real = history[0]!;
    const residue: TickMetrics = { ...real, tick: 1, completedRps: 1e-16, failedRps: 2e-16, errorRate: 0 };

    const [, errorRate] = errorRateData([real, residue]);

    expect(errorRate).toEqual([real.errorRate * 100, null]);
  });

  it("gives throughput as offered, completed, failed and waiting-to-retry rates", () => {
    const [, offered, completed, failed, waitingToRetry] = throughputData(history);

    expect(offered).toEqual(history.map((metrics) => metrics.offeredRps.total));
    expect(completed).toEqual(history.map((metrics) => metrics.completedRps));
    expect(failed).toEqual(history.map((metrics) => metrics.failedRps));
    expect(waitingToRetry).toEqual(history.map((metrics) => metrics.pendingRetryRps));
  });

  it("shows requests waiting to retry after the cache crash, which completed and failed hide", () => {
    const [, , , , waitingToRetry = []] = throughputData(history);

    expect(Math.max(...waitingToRetry.map((value) => value ?? 0))).toBeGreaterThan(0);
  });

  it("gives the monthly cost, which rises after the database upgrade", () => {
    const [, cost = []] = costData(history);

    expect(cost).toEqual(history.map((metrics) => metrics.monthlyCostUsd));
    expect(cost.at(-1)).toBeGreaterThan(cost[0]!);
  });
});

describe("markersFrom", () => {
  it("extracts the incident and the choice with the ticks they happened at", () => {
    const markers = markersFrom(history);
    const tickOf = (kind: string) => history.find((metrics) => metrics.events.some((event) => event.kind === kind))?.tick;

    expect(markers).toEqual([
      { tick: tickOf("incident"), kind: "incident", text: "The cache server crashes" },
      { tick: tickOf("choice"), kind: "choice", text: expect.any(String) as unknown },
    ]);
    expect(markers[0]?.tick).toBe(60);
    expect(markers[1]?.tick).toBe(70);
  });

  it("leaves out notes and rejected actions", () => {
    const real = history[0]!;
    const noisy: TickMetrics = {
      ...real,
      events: [
        { kind: "note", text: "a note" },
        { kind: "rejected", text: "Unknown action" },
      ],
    };

    expect(markersFrom([noisy])).toEqual([]);
  });

  it("leaves out an incident that changed nothing, but keeps one that did", () => {
    const real = history[0]!;
    const events: TickMetrics = {
      ...real,
      events: [
        { kind: "incident", text: "The cache server is back, but empty", noEffect: true },
        { kind: "incident", text: "The cache server crashes" },
      ],
    };

    expect(markersFrom([events])).toEqual([{ tick: real.tick, kind: "incident", text: "The cache server crashes" }]);
  });
});
