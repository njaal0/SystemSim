import { describe, expect, it } from "vitest";

import { loadScenario } from "../scenario/load.ts";
import type { Scenario } from "../scenario/schema.ts";
import { createSimulation } from "./create.ts";

type Nodes = Array<{ id: string; type: string; config: Record<string, unknown> }>;

/** A loaded LB -> app -> db scenario, optionally with other nodes (same ids, same edges). */
function shop(nodes?: Nodes): Scenario {
  const result = loadScenario({
    formatVersion: 1,
    id: "create-test",
    title: "Create test",
    summary: "A small shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks: 100 },
    architecture: {
      nodes: nodes ?? [
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: { servers: 3 } },
        { id: "db", type: "database", config: { cores: 8 } },
      ],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", retries: 2 },
      ],
      entry: "lb",
    },
    load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [],
    availableChoices: [],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.scenario;
}

describe("createSimulation: valid scenarios", () => {
  it("builds the state before tick 0", () => {
    const scenario = shop();
    const result = createSimulation(scenario);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    const { state } = result;

    expect(state.tick).toBe(0);
    expect(state.durationTicks).toBe(100);
    expect(state.tickSeconds).toBe(1);
    expect(state.load).toEqual(scenario.load);
    expect(state.entry).toBe("lb");
    expect(state.trafficMultiplier).toBe(1);
    expect(state.edges).toEqual([
      { from: "lb", to: "app", retries: 0, retriesInFlight: [] },
      {
        from: "app",
        to: "db",
        retries: 2,
        retriesInFlight: [
          { read: 0, write: 0 },
          { read: 0, write: 0 },
        ],
      },
    ]);
  });

  it("validates configs with defaults, takes initial component state from the type, and starts up", () => {
    const result = createSimulation(shop());
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    const app = result.state.nodes[1];
    expect(app).toEqual({
      id: "app",
      type: "appServer",
      config: { servers: 3, serviceTimeMs: { read: 20, write: 30 }, timeoutMs: 10_000 },
      state: { backlog: 0, backlogReadShare: 0.5 },
      health: { status: "up", factor: 1 },
    });
    expect(result.state.nodes.map((node) => node.id)).toEqual(["lb", "app", "db"]);
  });

  it("gives plain JSON data", () => {
    const result = createSimulation(shop());
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(JSON.parse(JSON.stringify(result.state))).toEqual(result.state);
  });
});

describe("createSimulation: errors", () => {
  it("reports a bad component config at its path in the scenario", () => {
    const result = createSimulation(
      shop([
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: {} },
        { id: "db", type: "database", config: { cores: 0, corez: 4 } },
      ]),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.path).sort()).toEqual([
      "architecture.nodes[2].config.cores",
      "architecture.nodes[2].config.corez",
    ]);
    expect(result.errors.find((e) => e.path.endsWith("corez"))?.message).toBe("unknown field");
  });

  it("reports an unknown component type at the node's type", () => {
    const result = createSimulation(
      shop([
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "mainframe", config: {} },
        { id: "db", type: "database", config: {} },
      ]),
    );
    expect(result).toEqual({
      ok: false,
      errors: [{ path: "architecture.nodes[1].type", message: 'unknown component type "mainframe"' }],
    });
  });

  it("reports every bad node, not just the first", () => {
    const result = createSimulation(
      shop([
        { id: "lb", type: "toString", config: {} },
        { id: "app", type: "appServer", config: { servers: 1.5 } },
        { id: "db", type: "database", config: {} },
      ]),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.path)).toEqual(["architecture.nodes[0].type", "architecture.nodes[1].config.servers"]);
    }
  });
});
