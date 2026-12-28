import { describe, expect, it } from "vitest";

import { totalRate } from "../components/rates.ts";
import { loadScenario } from "../scenario/load.ts";
import { OperationSchema, type Operation } from "../scenario/operation.ts";
import { createSimulation } from "./create.ts";
import { applyOperation, applyOperations, describeOperationErrors, type ApplyOperationResult } from "./operations.ts";
import { retriesDue } from "./retries.ts";
import type { SimState } from "./state.ts";
import { step as stepWith } from "./step.ts";

/** These tests make no choices, so the core gets a lookup that knows none. */
const step = (state: SimState): ReturnType<typeof stepWith> => stepWith(state, [], () => undefined);

/** The scenario behind `shop()`, as raw input for loadScenario. A fresh copy on every call. */
function shopScenario() {
  return {
    formatVersion: 1,
    id: "operations-test",
    title: "Operations test",
    summary: "An online shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks: 100 },
    architecture: {
      nodes: [
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: { servers: 2, serviceTimeMs: { read: 2, write: 4 } } },
        { id: "db", type: "database", config: { cores: 4, serviceTimeMs: { read: 8, write: 15 } } },
      ],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", retries: 2 },
      ],
      entry: "lb",
    },
    load: { users: { pattern: "steady", users: 600 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [] as unknown[],
    availableChoices: [] as string[],
  };
}

/** LB -> app -> db, with 2 retries on app -> db. 600 rps, 90% reads. */
function shop(): SimState {
  const loaded = loadScenario(shopScenario());
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const created = createSimulation(loaded.scenario);
  if (!created.ok) throw new Error(JSON.stringify(created.errors));
  return created.state;
}

/** The state after a successful operation; fails the test otherwise. */
function applied(result: ApplyOperationResult) {
  if (!result.ok) throw new Error(`expected success, got ${describeOperationErrors(result.errors)}`);
  return result;
}

/** The errors of a rejected operation as "path: message" strings; fails the test otherwise. */
function rejected(result: ApplyOperationResult): string[] {
  if (result.ok) throw new Error("expected the operation to be rejected");
  return result.errors.map((e) => (e.path === "" ? e.message : `${e.path}: ${e.message}`));
}

function nodeOf(state: SimState, id: string) {
  const found = state.nodes.find((n) => n.id === id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
}

/** The shop after two ticks with the db down: retries are in flight on app -> db. */
function withRetriesInFlight(): SimState {
  let state = applied(applyOperation(shop(), { op: "setHealth", node: "db", health: "down" })).state;
  state = step(state).state;
  state = step(state).state;
  return state;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("applyOperation: setConfig", () => {
  it("shallow-merges the patch into the config and validates the result", () => {
    const { state, lostRetries } = applied(applyOperation(shop(), { op: "setConfig", node: "app", patch: { servers: 5 } }));
    expect(nodeOf(state, "app").config).toEqual({ servers: 5, serviceTimeMs: { read: 2, write: 4 }, timeoutMs: 10_000 });
    expect(lostRetries).toEqual({ read: 0, write: 0 });
  });

  it("replaces a nested object as a whole", () => {
    const patch = { serviceTimeMs: { read: 1, write: 2 } };
    const { state } = applied(applyOperation(shop(), { op: "setConfig", node: "db", patch }));
    expect(nodeOf(state, "db").config).toMatchObject({ cores: 4, serviceTimeMs: { read: 1, write: 2 } });
  });

  it("keeps the component's state (a config change is not a restart)", () => {
    const before = withRetriesInFlight();
    const { state } = applied(applyOperation(before, { op: "setConfig", node: "db", patch: { cores: 8 } }));
    expect(nodeOf(state, "db").state).toBe(nodeOf(before, "db").state);
  });

  it.each<[Record<string, unknown>, string[]]>([
    [{ servers: 0 }, ["patch.servers: Too small: expected number to be >=1"]],
    [{ serverz: 3 }, ["patch.serverz: unknown field"]],
    [{ serviceTimeMs: { read: 1 } }, ["patch.serviceTimeMs.write: Invalid input: expected number, received undefined"]],
  ])("rejects a patch that makes the config invalid: %j", (patch, errors) => {
    const state = shop();
    expect(rejected(applyOperation(state, { op: "setConfig", node: "app", patch }))).toEqual(errors);
  });

  it("rejects an unknown node", () => {
    expect(rejected(applyOperation(shop(), { op: "setConfig", node: "dbx", patch: {} }))).toEqual([
      'node: unknown node "dbx"',
    ]);
  });
});

describe("applyOperation: setHealth", () => {
  it.each<[Operation, { status: string; factor: number }]>([
    [{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }, { status: "degraded", factor: 0.5 }],
    [{ op: "setHealth", node: "db", health: "degraded" }, { status: "degraded", factor: 1 }],
    [{ op: "setHealth", node: "db", health: "down" }, { status: "down", factor: 1 }],
    [{ op: "setHealth", node: "db", health: "up", factor: 0.3 }, { status: "up", factor: 1 }],
  ])("%j sets the health", (operation, health) => {
    expect(nodeOf(applied(applyOperation(shop(), operation)).state, "db").health).toEqual(health);
  });

  it("rejects an unknown node", () => {
    expect(rejected(applyOperation(shop(), { op: "setHealth", node: "dbx", health: "down" }))).toEqual([
      'node: unknown node "dbx"',
    ]);
  });
});

describe("applyOperation: addNode", () => {
  it("appends the node with its parsed config and initial state, and its edges with nothing in flight", () => {
    const { state } = applied(
      applyOperation(shop(), {
        op: "addNode",
        node: { id: "cache", type: "cache", config: { startWarm: false } },
        edges: [
          { from: "app", to: "cache" },
          { from: "cache", to: "db", retries: 2 },
        ],
      }),
    );
    const cache = state.nodes[3]!;
    expect(cache.id).toBe("cache");
    expect(cache.health).toEqual({ status: "up", factor: 1 });
    expect(cache.config).toMatchObject({ hitRate: 0.9, warmupSeconds: 60, startWarm: false });
    expect(cache.state).toMatchObject({ backlog: 0, warmth: 0 });
    expect(state.edges.slice(2)).toEqual([
      { from: "app", to: "cache", retries: 0, retriesInFlight: [] },
      {
        from: "cache",
        to: "db",
        retries: 2,
        retriesInFlight: [
          { read: 0, write: 0 },
          { read: 0, write: 0 },
        ],
      },
    ]);
  });

  it.each<[string, Operation, string[]]>([
    [
      "a duplicate id",
      { op: "addNode", node: { id: "db", type: "database", config: {} }, edges: [] },
      ['node.id: duplicate node id "db"'],
    ],
    [
      "an unknown type",
      { op: "addNode", node: { id: "q", type: "queue", config: {} }, edges: [] },
      ['node.type: unknown component type "queue"'],
    ],
    [
      "an invalid config",
      { op: "addNode", node: { id: "cache", type: "cache", config: { hitRate: 2 } }, edges: [] },
      ["node.config.hitRate: Too big: expected number to be <=1"],
    ],
    [
      "an edge to an unknown node",
      { op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "cache", to: "dbx" }] },
      ['edges[0].to: unknown node "dbx"'],
    ],
    [
      "an edge that does not touch the new node",
      { op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "lb", to: "db" }] },
      ['edges[0]: edge must start or end at the new node "cache"'],
    ],
    [
      "an edge into the entry node",
      { op: "addNode", node: { id: "gw", type: "loadBalancer", config: {} }, edges: [{ from: "gw", to: "lb" }] },
      ['edges[0].to: the entry node "lb" may not have incoming edges'],
    ],
    [
      "edges that form a cycle",
      {
        op: "addNode",
        node: { id: "cache", type: "cache", config: {} },
        edges: [
          { from: "db", to: "cache" },
          { from: "cache", to: "app" },
        ],
      },
      ["edges: the edges would form a cycle"],
    ],
  ])("rejects %s", (_, operation, errors) => {
    expect(rejected(applyOperation(shop(), operation))).toEqual(errors);
  });
});

describe("applyOperation: insertNode", () => {
  const cache = { id: "cache", type: "cache", config: { startWarm: false } };

  it("replaces from -> to, in place, by from -> node and node -> to, moving the retries in flight", () => {
    const before = withRetriesInFlight();
    const old = before.edges[1]!;
    expect(totalRate(retriesDue(old))).toBeGreaterThan(0);

    const { state, lostRetries } = applied(applyOperation(before, { op: "insertNode", node: cache, from: "app", to: "db" }));
    expect(state.nodes.map((n) => n.id)).toEqual(["lb", "app", "db", "cache"]);
    expect(state.nodes[3]!.state).toMatchObject({ backlog: 0, warmth: 0 });
    expect(state.edges).toEqual([
      before.edges[0],
      { from: "app", to: "cache", retries: 0, retriesInFlight: [] },
      { from: "cache", to: "db", retries: 2, retriesInFlight: old.retriesInFlight },
    ]);
    expect(lostRetries).toEqual({ read: 0, write: 0 });
  });

  it.each<[string, Operation, string[]]>([
    [
      "a missing edge",
      { op: "insertNode", node: { id: "cache", type: "cache", config: {} }, from: "lb", to: "db" },
      ['there is no edge from "lb" to "db"'],
    ],
    [
      "a used id",
      { op: "insertNode", node: { id: "app", type: "cache", config: {} }, from: "app", to: "db" },
      ['node.id: duplicate node id "app"'],
    ],
    [
      "an unknown type",
      { op: "insertNode", node: { id: "q", type: "queue", config: {} }, from: "app", to: "db" },
      ['node.type: unknown component type "queue"'],
    ],
    [
      "an invalid config",
      { op: "insertNode", node: { id: "cache", type: "cache", config: { hitRate: 2 } }, from: "app", to: "db" },
      ["node.config.hitRate: Too big: expected number to be <=1"],
    ],
  ])("rejects %s", (_, operation, errors) => {
    expect(rejected(applyOperation(shop(), operation))).toEqual(errors);
  });
});

describe("applyOperation: checks every operation against OperationSchema first", () => {
  it.each<[string, unknown, string[]]>([
    ["an unknown op", { op: "bogus" }, [
      "op: Invalid discriminator value. Expected 'setConfig' | 'setHealth' | 'addNode' | 'removeNode' | 'removeEdge' | 'addEdge' | 'insertNode'",
    ]],
    ["not an object", null, ["Invalid input: expected object, received null"]],
    ["a missing field", { op: "setHealth", node: "db" }, ['health: Invalid option: expected one of "up"|"degraded"|"down"']],
    [
      "edge retries above 5",
      { op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "app", to: "cache", retries: 7 }] },
      ["edges[0].retries: Too big: expected number to be <=5"],
    ],
  ])("rejects %s without throwing", (_, operation, errors) => {
    expect(rejected(applyOperation(shop(), operation as Operation))).toEqual(errors);
  });

  it("rejects an addNode with the same edge twice", () => {
    const operation: Operation = {
      op: "addNode",
      node: { id: "cache", type: "cache", config: {} },
      edges: [
        { from: "app", to: "cache" },
        { from: "app", to: "cache", retries: 1 },
      ],
    };
    expect(rejected(applyOperation(shop(), operation))).toEqual(['edges: duplicate edge from "app" to "cache"']);
  });
});

describe("applyOperation: removeNode and removeEdge", () => {
  it("removeNode removes the node and every edge touching it, returning their retries in flight", () => {
    const before = withRetriesInFlight();
    const inFlight = totalRate(retriesDue(before.edges[1]!));
    expect(inFlight).toBeGreaterThan(0);

    const { state, lostRetries } = applied(applyOperation(before, { op: "removeNode", node: "db" }));
    expect(state.nodes.map((n) => n.id)).toEqual(["lb", "app"]);
    expect(state.edges.map((e) => `${e.from}->${e.to}`)).toEqual(["lb->app"]);
    expect(totalRate(lostRetries)).toBeCloseTo(inFlight, 9);
  });

  it("removeNode rejects the entry node and unknown nodes", () => {
    expect(rejected(applyOperation(shop(), { op: "removeNode", node: "lb" }))).toEqual([
      'node: cannot remove the entry node "lb"',
    ]);
    expect(rejected(applyOperation(shop(), { op: "removeNode", node: "dbx" }))).toEqual(['node: unknown node "dbx"']);
  });

  it("removeEdge removes the edge and returns its retries in flight", () => {
    const before = withRetriesInFlight();
    const { state, lostRetries } = applied(applyOperation(before, { op: "removeEdge", from: "app", to: "db" }));
    expect(state.nodes).toBe(before.nodes);
    expect(state.edges.map((e) => `${e.from}->${e.to}`)).toEqual(["lb->app"]);
    expect(lostRetries).toEqual(retriesDue(before.edges[1]!));
  });

  it("removeEdge loses nothing when nothing is in flight", () => {
    const { lostRetries } = applied(applyOperation(shop(), { op: "removeEdge", from: "lb", to: "app" }));
    expect(lostRetries).toEqual({ read: 0, write: 0 });
  });

  it("removeEdge rejects an edge that does not exist", () => {
    expect(rejected(applyOperation(shop(), { op: "removeEdge", from: "lb", to: "db" }))).toEqual([
      'there is no edge from "lb" to "db"',
    ]);
  });
});

// state.ts promises that an edge's retriesInFlight is always `retries` long,
// and step rejects a state where it is not. Every operation must keep it.
describe("operations keep retriesInFlight exactly `retries` long", () => {
  it("through every kind of operation, with retries in flight", () => {
    const operations: Operation[] = [
      { op: "setConfig", node: "app", patch: { servers: 3 } },
      { op: "setHealth", node: "db", health: "degraded", factor: 0.5 },
      { op: "insertNode", node: { id: "cache", type: "cache", config: {} }, from: "app", to: "db" },
      { op: "addNode", node: { id: "app2", type: "appServer", config: {} }, edges: [{ from: "lb", to: "app2" }, { from: "app2", to: "db", retries: 3 }] },
      { op: "removeEdge", from: "app2", to: "db" },
      { op: "addNode", node: { id: "db2", type: "database", config: {} }, edges: [{ from: "app2", to: "db2", retries: 5 }] },
      { op: "removeNode", node: "db2" },
    ];
    let state = withRetriesInFlight();
    expect(totalRate(retriesDue(state.edges[1]!))).toBeGreaterThan(0);
    for (const operation of operations) {
      state = applied(applyOperation(state, operation)).state;
      for (const edge of state.edges) expect(edge.retriesInFlight).toHaveLength(edge.retries);
      // ...and a tick afterwards keeps it too.
      state = step(state).state;
      for (const edge of state.edges) expect(edge.retriesInFlight).toHaveLength(edge.retries);
    }
  });
});

describe("applyOperations", () => {
  const insertCache: Operation[] = [
    { op: "removeEdge", from: "app", to: "db" },
    {
      op: "addNode",
      node: { id: "cache", type: "cache", config: {} },
      edges: [
        { from: "app", to: "cache" },
        { from: "cache", to: "db" },
      ],
    },
  ];

  it("applies the operations in order and adds up the lost retries", () => {
    const before = withRetriesInFlight();
    const { state, lostRetries } = applied(applyOperations(before, insertCache));
    expect(state.edges.map((e) => `${e.from}->${e.to}`)).toEqual(["lb->app", "app->cache", "cache->db"]);
    expect(lostRetries).toEqual(retriesDue(before.edges[1]!));
  });

  it("is all or nothing: one rejected operation rejects the lot, with its index in the path", () => {
    const operations: Operation[] = [insertCache[0]!, { op: "setConfig", node: "db", patch: { cores: -1 } }];
    expect(rejected(applyOperations(shop(), operations))).toEqual([
      "operations[1].patch.cores: Too small: expected number to be >=1",
    ]);
  });
});

describe("operations: purity and serialisation", () => {
  const every: Operation[] = [
    { op: "setConfig", node: "app", patch: { servers: 3 } },
    { op: "setHealth", node: "db", health: "degraded", factor: 0.5 },
    { op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "app", to: "cache" }] },
    { op: "removeEdge", from: "app", to: "cache" },
    { op: "removeNode", node: "cache" },
    { op: "insertNode", node: { id: "proxy", type: "loadBalancer", config: {} }, from: "lb", to: "app" },
  ];

  it("never mutates the input state", () => {
    const state = deepFreeze(withRetriesInFlight());
    const before = JSON.stringify(state);
    expect(applyOperations(state, every).ok).toBe(true);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("operations survive a JSON round trip, and so does the state they produce", () => {
    const roundTripped = JSON.parse(JSON.stringify(every)) as unknown[];
    expect(roundTripped.map((op) => OperationSchema.parse(op))).toEqual(every);
    const { state } = applied(applyOperations(shop(), every));
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
  });
});

describe("a scenario with a bad incident is refused at load", () => {
  const cache = { id: "cache", type: "cache", config: {} };
  const badIncidents: Array<[string, Operation[]]> = [
    ["setConfig on an unknown node", [{ op: "setConfig", node: "dbx", patch: {} }]],
    ["setHealth on an unknown node", [{ op: "setHealth", node: "dbx", health: "down" }]],
    ["removing the entry node", [{ op: "removeNode", node: "lb" }]],
    ["removing an unknown node", [{ op: "removeNode", node: "dbx" }]],
    ["removing a missing edge", [{ op: "removeEdge", from: "lb", to: "db" }]],
    ["removing an edge twice", [{ op: "removeEdge", from: "app", to: "db" }, { op: "removeEdge", from: "app", to: "db" }]],
    ["addNode with a used id", [{ op: "addNode", node: { ...cache, id: "db" }, edges: [] }]],
    ["addNode with an edge to an unknown node", [{ op: "addNode", node: cache, edges: [{ from: "cache", to: "dbx" }] }]],
    ["addNode with an edge not touching it", [{ op: "addNode", node: cache, edges: [{ from: "lb", to: "db" }] }]],
    ["addNode with an edge into the entry", [{ op: "addNode", node: cache, edges: [{ from: "cache", to: "lb" }] }]],
    [
      "addNode closing a cycle",
      [{ op: "addNode", node: cache, edges: [{ from: "db", to: "cache" }, { from: "cache", to: "app" }] }],
    ],
    [
      "addNode with the same edge twice",
      [{ op: "addNode", node: cache, edges: [{ from: "app", to: "cache" }, { from: "app", to: "cache" }] }],
    ],
    ["insertNode on a missing edge", [{ op: "insertNode", node: cache, from: "lb", to: "db" }]],
    ["insertNode with a used id", [{ op: "insertNode", node: { ...cache, id: "app" }, from: "app", to: "db" }]],
    ["an operation on a node removed earlier", [{ op: "removeNode", node: "db" }, { op: "setHealth", node: "db", health: "up" }]],
  ];

  it.each(badIncidents)("%s", (_, operations) => {
    const loaded = loadScenario({ ...shopScenario(), incidents: [{ atTick: 1, label: "Bad", operations }] });
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
    const created = createSimulation(loaded.scenario);
    if (created.ok) throw new Error("expected the incident to be refused");
    // Only the last operation of each list is the bad one.
    for (const error of created.errors) expect(error.path).toMatch(`incidents[0].operations[${operations.length - 1}]`);
  });
});
