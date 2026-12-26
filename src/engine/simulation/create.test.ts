import { describe, expect, it } from "vitest";

import { loadScenario } from "../scenario/load.ts";
import type { Scenario } from "../scenario/schema.ts";
import { createSimulation } from "./create.ts";

type Nodes = Array<{ id: string; type: string; config: Record<string, unknown> }>;

type Incidents = Array<{ atTick: number; label: string; operations: unknown[] }>;

/** A loaded LB -> app -> db scenario, optionally with other nodes (same ids, same edges) and incidents. */
function shop(nodes?: Nodes, incidents: Incidents = [], availableChoices: string[] = []): Scenario {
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
    incidents,
    availableChoices,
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
    expect(state.incidents).toEqual([]);
    expect(state.availableChoices).toEqual([]);
    expect(state.appliedChoices).toEqual([]);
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

describe("createSimulation: incidents", () => {
  const slowDb = { atTick: 5, label: "Database slows down", operations: [{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }] };

  it("carries the incidents and available choices into the state", () => {
    const result = createSimulation(shop(undefined, [slowDb], ["addCache"]));
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(result.state.incidents).toEqual([slowDb]);
    expect(result.state.availableChoices).toEqual(["addCache"]);
    // Replaying the incidents at load does not apply them.
    expect(result.state.nodes[2]!.health).toEqual({ status: "up", factor: 1 });
  });

  it("validates each setConfig's merged config, with a path into the patch", () => {
    const result = createSimulation(
      shop(undefined, [
        {
          atTick: 3,
          label: "Retune",
          operations: [
            { op: "setConfig", node: "app", patch: { servers: 4 } },
            { op: "setConfig", node: "db", patch: { cores: 0 } },
          ],
        },
      ]),
    );
    expect(result).toEqual({
      ok: false,
      errors: [{ path: "incidents[0].operations[1].patch.cores", message: "Too small: expected number to be >=1" }],
    });
  });

  it("validates each addNode's config, with a path into the node's config", () => {
    const result = createSimulation(
      shop(undefined, [
        {
          atTick: 3,
          label: "Add cache",
          operations: [{ op: "addNode", node: { id: "cache", type: "cache", config: { hitRate: 1.5 } }, edges: [{ from: "app", to: "cache" }] }],
        },
      ]),
    );
    expect(result).toEqual({
      ok: false,
      errors: [{ path: "incidents[0].operations[0].node.config.hitRate", message: "Too big: expected number to be <=1" }],
    });
  });

  it("reports an addNode of an unknown component type at the node's type", () => {
    const result = createSimulation(
      shop(undefined, [{ atTick: 3, label: "Add", operations: [{ op: "addNode", node: { id: "q", type: "queue", config: {} }, edges: [] }] }]),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["incidents[0].operations[0].node.type"]);
  });

  it("replays in tick order, so a patch is merged into the config the node has at that point", () => {
    // In file order the cache would not exist yet when it is patched.
    const incidents: Incidents = [
      { atTick: 9, label: "Tune cache", operations: [{ op: "setConfig", node: "cache", patch: { hitRate: 0.5 } }] },
      {
        atTick: 2,
        label: "Add cache",
        operations: [{ op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "app", to: "cache" }] }],
      },
    ];
    expect(createSimulation(shop(undefined, incidents)).ok).toBe(true);

    // A later patch is checked against the config left by an earlier one:
    // latencyMs 40,000 is only invalid once timeoutMs is 30,000 again.
    incidents.push(
      { atTick: 10, label: "Long timeout", operations: [{ op: "setConfig", node: "cache", patch: { latencyMs: 40_000, timeoutMs: 50_000 } }] },
      { atTick: 11, label: "Short timeout", operations: [{ op: "setConfig", node: "cache", patch: { timeoutMs: 30_000 } }] },
    );
    const result = createSimulation(shop(undefined, incidents));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["incidents[3].operations[0].patch.timeoutMs"]);
  });

  it("keeps file order for incidents on the same tick", () => {
    const incidents: Incidents = [
      { atTick: 4, label: "First", operations: [{ op: "setConfig", node: "db", patch: { cores: 64 } }] },
      { atTick: 4, label: "Second", operations: [{ op: "setConfig", node: "db", patch: { cores: 0 } }] },
    ];
    const result = createSimulation(shop(undefined, incidents));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["incidents[1].operations[0].patch.cores"]);
  });

  it("reports every bad incident operation, not just the first", () => {
    const result = createSimulation(
      shop(undefined, [
        { atTick: 1, label: "A", operations: [{ op: "setConfig", node: "app", patch: { servers: 0 } }] },
        { atTick: 2, label: "B", operations: [{ op: "setConfig", node: "db", patch: { coress: 2 } }] },
      ]),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.path)).toEqual(["incidents[0].operations[0].patch.servers", "incidents[1].operations[0].patch.coress"]);
    }
  });
});
