import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { NodeMetrics, SimState, TickMetrics } from "../../engine";
import { ArchitectureDiagram } from "./ArchitectureDiagram.tsx";
import { runScenario } from "../testRuns.ts";

function edgeElement(container: HTMLElement, from: string, to: string): Element {
  const element = container.querySelector(`.diagram-edge[data-from="${from}"][data-to="${to}"]`);
  if (element === null) throw new Error(`edge ${from} -> ${to} not rendered`);
  return element;
}

/** The metrics with one node's metrics changed. */
function withNode(metrics: TickMetrics, id: string, change: Partial<NodeMetrics>): TickMetrics {
  const current = metrics.nodes[id];
  if (current === undefined) throw new Error(`no metrics for ${id}`);
  return { ...metrics, nodes: { ...metrics.nodes, [id]: { ...current, ...change } } };
}

function coldCacheAt(ticks: number): { state: SimState; metrics: TickMetrics } {
  const { state, metrics } = runScenario("cold-cache", ticks);
  if (metrics === undefined) throw new Error("no metrics");
  return { state, metrics };
}

function nodeElement(container: HTMLElement, id: string): Element {
  const element = container.querySelector(`[data-node-id="${id}"]`);
  if (element === null) throw new Error(`node ${id} not rendered`);
  return element;
}

describe("ArchitectureDiagram", () => {
  it("renders the structure before the first tick", () => {
    const { state } = runScenario("cold-cache");
    const { container } = render(<ArchitectureDiagram state={state} metrics={undefined} />);

    expect(container.querySelectorAll(".diagram-node")).toHaveLength(state.nodes.length);
    expect(container.querySelectorAll(".diagram-edge")).toHaveLength(state.edges.length);
    expect(nodeElement(container, "app").textContent).toContain("App servers");
    expect(nodeElement(container, "app").textContent).toContain("load: –");
    expect(container.querySelectorAll(".diagram-node__bar")).toHaveLength(0);
  });

  it("renders one element per node and per edge, with load and flow", () => {
    const { state, metrics } = runScenario("cold-cache", 10);
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    expect(container.querySelectorAll(".diagram-node")).toHaveLength(4);
    expect(container.querySelectorAll(".diagram-edge")).toHaveLength(3);
    const db = nodeElement(container, "db").textContent;
    expect(db).toContain("Database");
    expect(db).toMatch(/\d+% busy/);
    expect(db).toMatch(/in: [\d,.]+ rps/);
    expect(container.querySelector('.diagram-edge[data-from="lb"]')?.textContent).toMatch(/rps$/);
  });

  it("shows a down node as down, with its own class (cache crashes at tick 60)", () => {
    const { state, metrics } = runScenario("cold-cache", 61);
    expect(metrics?.nodes.cache?.health.status).toBe("down");
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const cache = nodeElement(container, "cache");
    expect(cache.classList.contains("diagram-node--down")).toBe(true);
    expect(cache.textContent).toContain("down");
    expect(nodeElement(container, "app").classList.contains("diagram-node--down")).toBe(false);
    expect(nodeElement(container, "app").classList.contains("diagram-node--up")).toBe(true);
  });

  it("flags utilisation above 100% as overloaded in text (the db once the cache is down)", () => {
    const { state, metrics } = coldCacheAt(61);
    const utilisation = metrics.nodes.db?.utilisation ?? 0;
    expect(utilisation).toBeCloseTo(1.47, 2);
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const node = nodeElement(container, "db");
    expect(node.classList.contains("diagram-node--overloaded")).toBe(true);
    expect(node.textContent).toContain(`${Math.round(utilisation * 100)}% overloaded`);
    expect(nodeElement(container, "app").classList.contains("diagram-node--overloaded")).toBe(false);
  });

  it("shows a node with no capacity as such, not as idle", () => {
    const { state, metrics } = coldCacheAt(61);
    expect(metrics.nodes.cache?.utilisation).toBe(0);
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const cache = nodeElement(container, "cache");
    expect(cache.textContent).toContain("load: – (no capacity)");
    expect(cache.textContent).not.toContain("busy");
    expect(cache.querySelector(".diagram-node__bar")).toBeNull();
  });

  it("renders a degraded node with a dashed class and its speed in text", () => {
    const { state, metrics } = coldCacheAt(10);
    const at = (factor: number) => {
      const degraded = withNode(metrics, "db", { health: { status: "degraded", factor } });
      const { container, unmount } = render(<ArchitectureDiagram state={state} metrics={degraded} />);
      const node = nodeElement(container, "db");
      const result = { degraded: node.classList.contains("diagram-node--degraded"), text: node.textContent };
      unmount();
      return result;
    };

    expect(at(0.5)).toEqual({ degraded: true, text: expect.stringContaining("degraded (50% speed)") as string });
    expect(at(0.001).text).toContain("degraded (1% speed)");
    const stopped = at(0);
    expect(stopped.text).toContain("down");
    expect(stopped.text).toContain("load: – (no capacity)");
  });

  it("labels each edge with the engine's flow, including retries during the cache outage", () => {
    const { state, metrics } = coldCacheAt(71);
    const flow = metrics.edges.find((e) => e.from === "cache" && e.to === "db");
    if (flow === undefined) throw new Error("no cache -> db flow");
    expect(flow.retryRps).toBeGreaterThan(0);
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const cacheToDb = edgeElement(container, "cache", "db").textContent;
    expect(cacheToDb).toContain(`${Math.round(flow.firstAttemptRps).toLocaleString("en-US")} rps`);
    expect(cacheToDb).toContain(`+ ${Math.round(flow.retryRps).toLocaleString("en-US")} retries`);
    // No retries on lb -> app.
    expect(edgeElement(container, "lb", "app").textContent).not.toContain("retries");
  });

  it("hides the queueing maths' tiny retry tail before the outage, and shows real retries during it", () => {
    const description = (container: HTMLElement) => container.querySelector("desc")?.textContent ?? "";

    // Metrics of tick 30: the cache is up. The engine's retry rate on
    // cache -> db is positive but negligible (around 1e-78 rps).
    const before = coldCacheAt(31);
    const beforeFlow = before.metrics.edges.find((e) => e.from === "cache" && e.to === "db");
    expect(beforeFlow?.retryRps).toBeLessThan(0.05);
    const quiet = render(<ArchitectureDiagram state={before.state} metrics={before.metrics} />);
    expect(edgeElement(quiet.container, "cache", "db").textContent).not.toContain("retries");
    expect(quiet.container.querySelector(".diagram-edge__retries")).toBeNull();
    expect(description(quiet.container)).not.toContain("retries");
    quiet.unmount();

    // Metrics of tick 70: the cache crashed at tick 60.
    const during = coldCacheAt(71);
    const busy = render(<ArchitectureDiagram state={during.state} metrics={during.metrics} />);
    expect(edgeElement(busy.container, "cache", "db").querySelector(".diagram-edge__retries")).not.toBeNull();
    expect(description(busy.container)).toMatch(/cache sends to db, .* plus .* retries\./);
  });

  it("draws the arrowheads at a fixed size, not scaled by the stroke width", () => {
    const { state, metrics } = coldCacheAt(10);
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const marker = container.querySelector("marker");
    expect(marker?.getAttribute("markerUnits")).toBe("userSpaceOnUse");
    expect(marker?.getAttribute("markerWidth")).toBe("10");
  });

  it("shortens long ids, keeps the full id in a tooltip, and writes huge rates compactly", () => {
    const { state, metrics } = coldCacheAt(10);
    const longId = "primary-database-eu-west-1";
    const renamed: SimState = {
      ...state,
      nodes: state.nodes.map((n) => (n.id === "db" ? { ...n, id: longId } : n)),
      edges: state.edges.map((e) => (e.to === "db" ? { ...e, to: longId } : e)),
    };
    const db = metrics.nodes.db;
    if (db === undefined) throw new Error("no db metrics");
    const huge: TickMetrics = {
      ...metrics,
      nodes: { ...metrics.nodes, [longId]: { ...db, arrivalsRps: 1_234_567 } },
      edges: metrics.edges.map((e) => (e.to === "db" ? { ...e, to: longId, firstAttemptRps: 25_400, retryRps: 0 } : e)),
    };
    const { container } = render(<ArchitectureDiagram state={renamed} metrics={huge} />);

    const node = nodeElement(container, longId);
    expect(node.querySelector("title")?.textContent).toBe(longId);
    expect(node.querySelector(".diagram-node__id")?.textContent).toBe("primary-databas…");
    expect(node.textContent).toContain("in: 1.23M rps");
    expect(edgeElement(container, "cache", longId).textContent).toBe("25.4K rps");
  });

  it("describes every node and its status to screen readers", () => {
    const { state, metrics } = runScenario("cold-cache", 61);
    render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const image = screen.getByRole("img", { name: "Architecture diagram" });
    const descId = image.getAttribute("aria-describedby") ?? "";
    const description = document.getElementById(descId)?.textContent ?? "";
    expect(description).toContain("cache, Cache: down");
    expect(description).toContain("lb, Load balancer: up");
    expect(description).toMatch(/db, Database: up, (\d+% busy|overloaded at \d+%), [\d,.]+ rps arriving\./);
  });

  it("falls back to the raw type for an unknown component type", () => {
    const { state } = runScenario("growing-pains");
    const renamed = { ...state, nodes: state.nodes.map((n) => (n.id === "db" ? { ...n, type: "queue" } : n)) };
    const { container } = render(<ArchitectureDiagram state={renamed} />);

    expect(nodeElement(container, "db").textContent).toContain("queue");
  });
});
