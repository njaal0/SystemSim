import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { NodeMetrics, SimState, TickMetrics } from "../../engine";
import diagramCss from "./ArchitectureDiagram.css?raw";
import { ArchitectureDiagram } from "./ArchitectureDiagram.tsx";
import { warmthLabel } from "./capacity.ts";
import {
  NODE_BAR_GAP,
  NODE_BAR_HEIGHT,
  NODE_BAR_INSET,
  NODE_HEIGHT,
  NODE_LINE_COUNT,
  NODE_TEXT_DESCENT,
} from "./layout.ts";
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
    expect(cache.textContent).toContain("load: – (unavailable)");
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
    expect(stopped.text).toContain("load: – (unavailable)");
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

    const markers = container.querySelectorAll("marker");
    expect(markers.length).toBeGreaterThan(0);
    for (const marker of markers) {
      expect(marker.getAttribute("markerUnits")).toBe("userSpaceOnUse");
      expect(marker.getAttribute("markerWidth")).toBe("10");
    }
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
    expect(description).toMatch(/db, Database: up, 2 cores, (\d+% busy|overloaded at \d+%), [\d,.]+ rps arriving\./);
    expect(description).toContain("cache, Cache: down, answers 0% of requests and is cold, unavailable, ");
    expect(description).not.toMatch(/Cache: [^.]*busy/);
  });

  it("keeps every line of text above the load bar", () => {
    const { state, metrics } = coldCacheAt(10);
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const barTop = NODE_HEIGHT - NODE_BAR_HEIGHT - NODE_BAR_INSET;
    for (const node of container.querySelectorAll(".diagram-node")) {
      const lines = [...node.querySelectorAll(":scope > text")];
      expect(lines.length).toBeLessThanOrEqual(NODE_LINE_COUNT);
      for (const line of lines) {
        expect(Number(line.getAttribute("y")) + NODE_TEXT_DESCENT + NODE_BAR_GAP).toBeLessThanOrEqual(barTop);
      }
      const bar = node.querySelector(".diagram-node__bar");
      expect(Number(bar?.getAttribute("y"))).toBe(barTop);
    }
    // The cache shows all its lines, so the count is the real one.
    expect(nodeElement(container, "cache").querySelectorAll(":scope > text")).toHaveLength(NODE_LINE_COUNT);
  });

  it("shows a read replica as its own box, and its edge as reads only, in text and to screen readers", () => {
    const { state, metrics } = runScenario("cold-cache", 2, [{ type: "choose", choiceId: "addReadReplica" }]);
    const replica = state.nodes.find((node) => node.type === "readReplica");
    if (replica === undefined) throw new Error("no replica added");
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const box = nodeElement(container, replica.id);
    expect(box.querySelector(".diagram-node__type")?.textContent).toBe("Read replica");
    expect(box.querySelector(".diagram-node__capacity")?.textContent).toBe("2 cores");

    const toReplica = edgeElement(container, "cache", replica.id);
    expect(toReplica.classList.contains("diagram-edge--partial")).toBe(true);
    expect(toReplica.querySelector(".diagram-edge__classes")?.textContent).toBe("reads only");
    expect(toReplica.textContent).toMatch(/^reads only[\d,.]+ rps/);
    // The database's edge carries every class, so it says nothing extra.
    const toDb = edgeElement(container, "cache", "db");
    expect(toDb.classList.contains("diagram-edge--partial")).toBe(false);
    expect(toDb.querySelector(".diagram-edge__classes")).toBeNull();
    // Solid: no dash set on the element either, only the stylesheet may dash.
    expect(container.querySelector("[stroke-dasharray], [style*='dasharray']")).toBeNull();
    // Its arrowhead matches its accent stroke.
    const arrowheadOf = (edge: Element) => {
      const id = /^url\(#(.+)\)$/.exec(edge.querySelector("path")?.getAttribute("marker-end") ?? "")?.[1] ?? "";
      return document.getElementById(id)?.querySelector("path");
    };
    expect(arrowheadOf(toReplica)?.classList.contains("architecture-diagram__arrowhead--partial")).toBe(true);
    expect(arrowheadOf(toDb)?.classList.contains("architecture-diagram__arrowhead--partial")).toBe(false);

    const descId = screen.getByRole("img", { name: "Architecture diagram" }).getAttribute("aria-describedby") ?? "";
    const description = document.getElementById(descId)?.textContent ?? "";
    expect(description).toMatch(new RegExp(`${replica.id}, Read replica: up, 2 cores, `));
    expect(description).toMatch(new RegExp(`cache sends reads only to ${replica.id}, [\\d,.]+ rps\\.`));
    expect(description).toMatch(/cache sends to db, [\d,.]+ rps/);
  });

  it("says reads only on such an edge before the first tick too", () => {
    const { state } = runScenario("growing-pains", 1, [{ type: "choose", choiceId: "addReadReplica" }]);
    const { container } = render(<ArchitectureDiagram state={state} />);
    const replica = state.nodes.find((node) => node.type === "readReplica");
    if (replica === undefined) throw new Error("no replica added");

    expect(edgeElement(container, "app", replica.id).textContent).toBe("reads only");
  });

  it("keeps the reads only line at least one line of text above the edge's flow label", () => {
    const { state, metrics } = runScenario("cold-cache", 2, [{ type: "choose", choiceId: "addReadReplica" }]);
    const replica = state.nodes.find((node) => node.type === "readReplica");
    if (replica === undefined) throw new Error("no replica added");
    const { container } = render(<ArchitectureDiagram state={state} metrics={metrics} />);

    const [classes, flow] = [...edgeElement(container, "cache", replica.id).querySelectorAll("text")];
    // 13 px text: closer baselines than this would overlap.
    expect(Number(flow?.getAttribute("y")) - Number(classes?.getAttribute("y"))).toBeGreaterThanOrEqual(13);
  });

  it("on an arc, where there is room for one line, says reads only once, in front of the flow", () => {
    // No scenario draws such an arc, so add one: lb -> db skips two columns.
    const { state, metrics } = coldCacheAt(2);
    const arced: SimState = { ...state, edges: [...state.edges, { from: "lb", to: "db", classes: ["read"], retries: 0, retriesInFlight: [] }] };
    const withFlow: TickMetrics = {
      ...metrics,
      edges: [...metrics.edges, { from: "lb", to: "db", firstAttemptRps: 500, retryRps: 0 }],
    };

    const after = render(<ArchitectureDiagram state={arced} metrics={withFlow} />);
    const edge = edgeElement(after.container, "lb", "db");
    expect(edge.classList.contains("diagram-edge--arc")).toBe(true);
    expect([...edge.querySelectorAll("text")].map((text) => text.textContent)).toEqual(["reads only: 500 rps"]);
    after.unmount();

    const before = render(<ArchitectureDiagram state={arced} metrics={undefined} />);
    expect(
      [...edgeElement(before.container, "lb", "db").querySelectorAll("text")].map((text) => text.textContent),
    ).toEqual(["reads only"]);
  });

  it("shows the load balancer turning reads away while it sheds, and nothing once it stops", () => {
    const shedding = runScenario("cold-cache", 2, [{ type: "choose", choiceId: "shedBrowsing" }]);
    const { container, unmount } = render(<ArchitectureDiagram state={shedding.state} metrics={shedding.metrics} />);

    expect(nodeElement(container, "lb").querySelector(".diagram-node__capacity")?.textContent).toBe("sheds 60% of reads");
    const descId = screen.getByRole("img", { name: "Architecture diagram" }).getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(descId)?.textContent).toContain(
      "lb, Load balancer: up, turns away 60% of reads at once; every write goes through, ",
    );
    unmount();

    // Turned off again by stopShedding, through the engine: no line, as before shedding.
    const stopped = runScenario("cold-cache", 2, [
      { type: "choose", choiceId: "shedBrowsing" },
      { type: "choose", choiceId: "stopShedding" },
    ]);
    const after = render(<ArchitectureDiagram state={stopped.state} metrics={stopped.metrics} />);
    expect(nodeElement(after.container, "lb").querySelector(".diagram-node__capacity")).toBeNull();
  });

  it("falls back to the raw type for an unknown component type", () => {
    const { state } = runScenario("growing-pains");
    const renamed = { ...state, nodes: state.nodes.map((n) => (n.id === "db" ? { ...n, type: "queue" } : n)) };
    const { container } = render(<ArchitectureDiagram state={renamed} />);

    expect(nodeElement(container, "db").textContent).toContain("queue");
  });
});

describe("ArchitectureDiagram styles", () => {
  // Each rule as [selectors, declarations], comments removed.
  const rules = [...diagramCss.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)].map(
    (match) => [match[1]?.trim() ?? "", match[2] ?? ""] as const,
  );

  it("dashes only degraded and down nodes, so a dash always means trouble", () => {
    const dashed = rules.filter(([, declarations]) => declarations.includes("stroke-dasharray"));
    expect(dashed.map(([selectors]) => selectors)).toEqual([
      ".diagram-node--degraded .diagram-node__box",
      ".diagram-node--down .diagram-node__box",
    ]);
  });

  it("gives edge labels a halo in the panel's colour, so an edge line under a label does not hide it", () => {
    const declarations = rules
      .filter(([selectors]) => selectors === ".diagram-edge text")
      .map(([, body]) => body)
      .join(";");
    const value = (property: string) => new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(declarations)?.[1]?.trim();

    expect(value("paint-order")).toBe("stroke");
    expect(value("stroke")).toBe("var(--colour-surface)");
    expect(value("stroke-linejoin")).toBe("round");
    expect(Number.parseFloat(value("stroke-width") ?? "0")).toBeGreaterThanOrEqual(3);
  });
});

describe("ArchitectureDiagram capacity", () => {
  const choose = (choiceId: string) => ({ type: "choose", choiceId });

  function capacityOf(state: SimState, id: string, metrics?: TickMetrics): string | null {
    const { container, unmount } = render(<ArchitectureDiagram state={state} metrics={metrics} />);
    const text = nodeElement(container, id).querySelector(".diagram-node__capacity")?.textContent ?? null;
    unmount();
    return text;
  }

  /** The cache's warmth in a state, as the engine holds it. */
  function cacheWarmth(state: SimState): number {
    const warmth = (state.nodes.find((n) => n.id === "cache")?.state as { warmth?: unknown } | undefined)?.warmth;
    if (typeof warmth !== "number") throw new Error("no cache warmth");
    return warmth;
  }

  /** The share the engine's metrics say the cache answered: (served − forwarded) / served. */
  function engineAnswered(metrics: TickMetrics | undefined): number {
    const cache = metrics?.nodes.cache;
    if (cache === undefined) throw new Error("no cache metrics");
    return (cache.servedRps - cache.forwardedRps) / cache.servedRps;
  }

  /** "answers 73%, warm" → 0.73. */
  function answeredShown(label: string | null): number {
    const match = /^answers (\d+)%/.exec(label ?? "");
    if (match === null) throw new Error(`no answered share in ${String(label)}`);
    return Number(match[1]) / 100;
  }

  /** "answers 31%, 35% warm" → 0.35, "cold" → 0, "warm" → 1. */
  function warmthShown(label: string | null): number {
    if (label?.endsWith(", cold") === true) return 0;
    if (label?.endsWith(", warm") === true) return 1;
    const match = /, (\d+)% warm$/.exec(label ?? "");
    if (match === null) throw new Error(`no warmth in ${String(label)}`);
    return Number(match[1]) / 100;
  }

  /** The x of a node box, from its transform. */
  function nodeX(container: HTMLElement, id: string): number {
    const match = /translate\(([\d.]+) /.exec(nodeElement(container, id).getAttribute("transform") ?? "");
    if (match === null) throw new Error(`no position for ${id}`);
    return Number(match[1]);
  }

  describe("in Growing pains", () => {
    it("shows the starting app servers and database cores, and nothing for the load balancer", () => {
      const { state } = runScenario("growing-pains");
      const { container } = render(<ArchitectureDiagram state={state} />);

      expect(nodeElement(container, "app").querySelector(".diagram-node__capacity")?.textContent).toBe("4 servers");
      expect(nodeElement(container, "db").querySelector(".diagram-node__capacity")?.textContent).toBe("2 cores");
      expect(nodeElement(container, "lb").querySelector(".diagram-node__capacity")).toBeNull();
    });

    it("counts one more app server after addAppServer", () => {
      const before = runScenario("growing-pains", 1);
      const after = runScenario("growing-pains", 1, [choose("addAppServer")]);
      const servers = (state: SimState) => (state.nodes.find((n) => n.id === "app")?.config as { servers: number }).servers;
      expect(servers(after.state)).toBe(servers(before.state) + 1);

      expect(capacityOf(before.state, "app", before.metrics)).toBe("4 servers");
      expect(capacityOf(after.state, "app", after.metrics)).toBe("5 servers");
      expect(capacityOf(after.state, "db", after.metrics)).toBe("2 cores");
    });

    it("doubles the database cores after upgradeDatabase", () => {
      const after = runScenario("growing-pains", 1, [choose("upgradeDatabase")]);

      expect(capacityOf(after.state, "db", after.metrics)).toBe("4 cores");
      expect(capacityOf(after.state, "app", after.metrics)).toBe("4 servers");
    });

    it("adds a cold cache between the app servers and the database after addCache, which then warms up", () => {
      const before = runScenario("growing-pains", 10);
      const added = runScenario("growing-pains", 11, [choose("addCache")], 10);
      const { container } = render(<ArchitectureDiagram state={added.state} metrics={added.metrics} />);

      expect(container.querySelectorAll(".diagram-node")).toHaveLength(before.state.nodes.length + 1);
      const cache = nodeElement(container, "cache");
      expect(cache.textContent).toContain("Cache");
      expect(container.querySelector('.diagram-edge[data-from="app"][data-to="cache"]')).not.toBeNull();
      expect(container.querySelector('.diagram-edge[data-from="cache"][data-to="db"]')).not.toBeNull();
      expect(container.querySelector('.diagram-edge[data-from="app"][data-to="db"]')).toBeNull();
      expect(nodeX(container, "cache")).toBeGreaterThan(nodeX(container, "app"));
      expect(nodeX(container, "cache")).toBeLessThan(nodeX(container, "db"));

      // It starts empty: in its first tick it answered nothing, and it has
      // warmed by one tick's worth.
      const first = cache.querySelector(".diagram-node__capacity")?.textContent ?? null;
      expect(first).toBe(`answers 0%, ${warmthLabel(cacheWarmth(added.state))}`);
      expect(warmthShown(first)).toBeLessThanOrEqual(0.05);

      // A few dozen ticks later it is clearly warmer, but not yet full, and
      // it answers a clearly larger share, as the engine measured it.
      const later = runScenario("growing-pains", 41, [choose("addCache")], 10);
      const laterLabel = capacityOf(later.state, "cache", later.metrics);
      const laterWarmth = warmthShown(laterLabel);
      expect(laterWarmth).toBeGreaterThan(warmthShown(first) + 0.2);
      expect(laterWarmth).toBeLessThan(1);
      expect(answeredShown(laterLabel)).toBeGreaterThan(answeredShown(first) + 0.1);
      expect(answeredShown(laterLabel)).toBeCloseTo(engineAnswered(later.metrics), 2);

      // And more again later still.
      const warmer = runScenario("growing-pains", 71, [choose("addCache")], 10);
      expect(answeredShown(capacityOf(warmer.state, "cache", warmer.metrics))).toBeGreaterThan(answeredShown(laterLabel));
    });
  });

  describe("in Cold cache", () => {
    it("shows a dash for what the cache answers before the first tick, as there is nothing measured yet", () => {
      const { state } = runScenario("cold-cache");
      expect(capacityOf(state, "cache")).toBe("answers –, warm");
      expect(capacityOf(state, "app")).toBe("6 servers");
      expect(capacityOf(state, "db")).toBe("2 cores");
    });

    it("shows the share of requests the warm cache answered, as the engine measured it", () => {
      const { state, metrics } = coldCacheAt(30);
      const expected = engineAnswered(metrics);
      expect(expected).toBeGreaterThan(0.7);
      expect(expected).toBeLessThan(0.75);
      expect(capacityOf(state, "cache", metrics)).toBe(`answers ${Math.round(expected * 100)}%, warm`);
    });

    it("shows a dash when the cache's metrics are zero or malformed", () => {
      const { state, metrics } = coldCacheAt(30);
      expect(capacityOf(state, "cache", withNode(metrics, "cache", { servedRps: 0, forwardedRps: 0 }))).toBe(
        "answers –, warm",
      );
      expect(capacityOf(state, "cache", withNode(metrics, "cache", { servedRps: Number.NaN }))).toBe("answers –, warm");
      expect(capacityOf(state, "cache", withNode(metrics, "cache", { forwardedRps: 1e9 }))).toBe("answers 0%, warm");
    });

    it("shows the cache down and cold after the crash at tick 60, then warming after it is back at tick 120", () => {
      const crashed = coldCacheAt(61);
      const { container, unmount } = render(<ArchitectureDiagram state={crashed.state} metrics={crashed.metrics} />);
      const cache = nodeElement(container, "cache");
      expect(cache.querySelector(".diagram-node__health")?.textContent).toBe("down");
      expect(cache.querySelector(".diagram-node__capacity")?.textContent).toBe("answers 0%, cold");
      unmount();

      // Still down and cold just before it comes back.
      const justBefore = coldCacheAt(120);
      expect(capacityOf(justBefore.state, "cache", justBefore.metrics)).toBe("answers 0%, cold");

      // Back up on tick 120, empty: one tick of warming.
      const back = coldCacheAt(121);
      const backLabel = capacityOf(back.state, "cache", back.metrics);
      expect(back.metrics.nodes.cache?.health.status).toBe("up");
      expect(warmthShown(backLabel)).toBeGreaterThan(0);
      expect(backLabel).toBe(`answers 0%, ${warmthLabel(cacheWarmth(back.state))}`);

      const warming = coldCacheAt(150);
      expect(warmthShown(capacityOf(warming.state, "cache", warming.metrics))).toBeGreaterThan(warmthShown(backLabel));
    });
  });
});
