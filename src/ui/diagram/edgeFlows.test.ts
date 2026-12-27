// The per-edge flows the diagram labels its edges with (TickMetrics.edges),
// checked on real runs of the built-in scenarios. The engine's own tests use
// synthetic graphs; these use the real ones, which the engine may not import
// (ADR 0003).

import { describe, expect, it } from "vitest";

import type { EdgeMetrics, TickMetrics } from "../../engine";
import { runScenario, runScenarioData, scenarioData } from "../testRuns.ts";

function edge(metrics: TickMetrics | undefined, from: string, to: string): EdgeMetrics {
  const found = metrics?.edges.find((e) => e.from === from && e.to === to);
  if (found === undefined) throw new Error(`no metrics for edge ${from} -> ${to}`);
  return found;
}

function node(metrics: TickMetrics | undefined, id: string) {
  const found = metrics?.nodes[id];
  if (found === undefined) throw new Error(`no metrics for node ${id}`);
  return found;
}

describe("edge flows on real runs", () => {
  it.each(["cold-cache", "growing-pains"])(
    "add up to every node's arrivals in every tick of %s (first attempts + retries + user traffic)",
    (id) => {
      const { state, history } = runScenario(id, 600);
      expect(history.length).toBeGreaterThan(0);
      for (const metrics of history) {
        const intoNode = new Map<string, number>();
        for (const flow of metrics.edges) {
          intoNode.set(flow.to, (intoNode.get(flow.to) ?? 0) + flow.firstAttemptRps + flow.retryRps);
        }
        for (const [nodeId, nodeMetrics] of Object.entries(metrics.nodes)) {
          const expected = (intoNode.get(nodeId) ?? 0) + (nodeId === state.entry ? metrics.offeredRps.total : 0);
          expect(Math.abs(nodeMetrics.arrivalsRps - expected), `tick ${metrics.tick}, ${nodeId}`).toBeLessThanOrEqual(
            1e-9 * Math.max(1, expected),
          );
        }
      }
    },
  );

  it("the down cache forwards everything: cache -> db first attempts equal the cache's arrivals", () => {
    const { metrics } = runScenario("cold-cache", 61);
    expect(node(metrics, "cache").health.status).toBe("down");
    expect(edge(metrics, "cache", "db").firstAttemptRps).toBeCloseTo(node(metrics, "cache").arrivalsRps, 9);
  });

  it("shows the retries on cache -> db during the outage, and they are the db's extra arrivals", () => {
    const { metrics } = runScenario("cold-cache", 71);
    const cacheToDb = edge(metrics, "cache", "db");
    expect(cacheToDb.retryRps).toBeGreaterThan(0);
    expect(node(metrics, "db").arrivalsRps).toBeCloseTo(cacheToDb.firstAttemptRps + cacheToDb.retryRps, 6);
    expect(node(metrics, "db").arrivalsRps).toBeGreaterThan(cacheToDb.firstAttemptRps);
  });

  it("splits a fan-out equally (no built-in graph has one, so this adds a second app tier)", () => {
    const data = structuredClone(scenarioData("growing-pains")) as {
      architecture: { nodes: Array<{ id: string }>; edges: Array<{ from: string; to: string }> };
    };
    const app = data.architecture.nodes.find((n) => n.id === "app");
    if (app === undefined) throw new Error("no app node");
    data.architecture.nodes.push({ ...app, id: "app2" });
    data.architecture.edges.push({ from: "lb", to: "app2" }, { from: "app2", to: "db" });

    const { metrics } = runScenarioData(data, 5);
    const forwarded = node(metrics, "lb").forwardedRps;
    expect(forwarded).toBeGreaterThan(0);
    expect(edge(metrics, "lb", "app").firstAttemptRps).toBeCloseTo(forwarded / 2, 9);
    expect(edge(metrics, "lb", "app2").firstAttemptRps).toBeCloseTo(forwarded / 2, 9);
  });
});
