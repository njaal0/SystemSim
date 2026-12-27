// Per-class edge routing: an edge may carry only some request classes
// (`classes`), and a node splits each class equally over the outgoing edges
// that carry it. See scenario/edgeClasses.ts and step.ts.

import { describe, expect, it } from "vitest";

import { totalRate } from "../components/rates.ts";
import type { ComponentHealth } from "../components/types.ts";
import { loadScenario } from "../scenario/load.ts";
import { EdgeSpecSchema, type Operation } from "../scenario/operation.ts";
import type { Incident } from "../scenario/schema.ts";
import type { ChoiceRecipe } from "./changes.ts";
import { createSimulation } from "./create.ts";
import type { EdgeMetrics, TickMetrics } from "./metrics.ts";
import { applyOperation, applyOperations, describeOperationErrors, type ApplyOperationResult } from "./operations.ts";
import { tracePaths, type FlowPath, type PathNodeInput } from "./paths.ts";
import { retriesDue } from "./retries.ts";
import type { SimState } from "./state.ts";
import { step as stepWith } from "./step.ts";

const step = (state: SimState): ReturnType<typeof stepWith> => stepWith(state, [], () => undefined);

type EdgeInput = { from: string; to: string; retries?: number; classes?: string[] };

const DB_CONFIG = { cores: 16, serviceTimeMs: { read: 8, write: 15 } };

/**
 * LB -> app -> db, plus app -> replica that carries reads only. The replica
 * is a second database node (there is no replica component in the core).
 * 600 rps, 90% reads: 540 reads and 60 writes.
 */
function scenario(options: { replicaRetries?: number; edges?: EdgeInput[]; incidents?: Incident[] } = {}): unknown {
  const edges: EdgeInput[] = options.edges ?? [
    { from: "lb", to: "app" },
    { from: "app", to: "db" },
    { from: "app", to: "replica", retries: options.replicaRetries ?? 0, classes: ["read"] },
  ];
  return {
    formatVersion: 1,
    id: "class-routing",
    title: "Class routing",
    summary: "An online shop with a read replica.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks: 200 },
    architecture: {
      nodes: [
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: { servers: 4, serviceTimeMs: { read: 2, write: 4 } } },
        { id: "db", type: "database", config: DB_CONFIG },
        { id: "replica", type: "database", config: DB_CONFIG },
      ],
      edges,
      entry: "lb",
    },
    load: { users: { pattern: "steady", users: 600 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: options.incidents ?? [],
    availableChoices: [],
  };
}

function shop(options: Parameters<typeof scenario>[0] = {}): SimState {
  const loaded = loadScenario(scenario(options));
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const created = createSimulation(loaded.scenario);
  if (!created.ok) throw new Error(JSON.stringify(created.errors));
  return created.state;
}

function run(state: SimState, ticks: number): { metrics: TickMetrics[]; state: SimState } {
  const metrics: TickMetrics[] = [];
  let current = state;
  for (let i = 0; i < ticks; i++) {
    const result = step(current);
    metrics.push(result.metrics);
    current = result.state;
  }
  return { metrics, state: current };
}

function last<T>(list: readonly T[]): T {
  const item = list[list.length - 1];
  if (item === undefined) throw new Error("empty list");
  return item;
}

function edgeMetrics(metrics: TickMetrics, from: string, to: string): EdgeMetrics {
  const found = metrics.edges.find((e) => e.from === from && e.to === to);
  if (found === undefined) throw new Error(`no edge ${from} -> ${to}`);
  return found;
}

function edgeOf(state: SimState, from: string, to: string) {
  const found = state.edges.find((e) => e.from === from && e.to === to);
  if (found === undefined) throw new Error(`no edge ${from} -> ${to}`);
  return found;
}

function withHealth(state: SimState, id: string, health: ComponentHealth): SimState {
  return { ...state, nodes: state.nodes.map((n) => (n.id === id ? { ...n, health } : n)) };
}

const label = (p: FlowPath): string =>
  `${p.class}: ${p.nodes.join(">")}${p.attempt > 0 ? ` (retry ${p.attempt})` : ""}`;

function applied(result: ApplyOperationResult) {
  if (!result.ok) throw new Error(`expected success, got ${describeOperationErrors(result.errors)}`);
  return result;
}

function rejected(result: ApplyOperationResult): string[] {
  if (result.ok) throw new Error("expected the operation to be rejected");
  return result.errors.map((e) => (e.path === "" ? e.message : `${e.path}: ${e.message}`));
}

const APP_HAS_NO_WRITE_EDGE = 'node "app" has outgoing edges, but none that carries write requests';

describe("EdgeSpecSchema: classes", () => {
  it("accepts one or both classes, or none given", () => {
    expect(EdgeSpecSchema.safeParse({ from: "a", to: "b", classes: ["read"] }).success).toBe(true);
    expect(EdgeSpecSchema.safeParse({ from: "a", to: "b", classes: ["write", "read"] }).success).toBe(true);
    expect(EdgeSpecSchema.safeParse({ from: "a", to: "b" }).success).toBe(true);
  });

  it("rejects an empty list, a repeated class and an unknown class", () => {
    const messages = (classes: unknown): string[] => {
      const parsed = EdgeSpecSchema.safeParse({ from: "a", to: "b", classes });
      return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
    };
    expect(messages([])).toEqual(["must name at least one request class"]);
    expect(messages(["read", "read"])).toEqual(["must not name a request class twice"]);
    expect(messages(["delete"])).toHaveLength(1);
  });

  it("reports a bad classes list at load with its path", () => {
    const loaded = loadScenario(
      scenario({
        edges: [
          { from: "lb", to: "app" },
          { from: "app", to: "db", classes: [] },
        ],
      }),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) {
      expect(loaded.errors).toContainEqual({
        path: "architecture.edges[1].classes",
        message: "must name at least one request class",
      });
    }
  });
});

describe("edge state: classes", () => {
  it("keeps an edge's classes and leaves them out for an edge that carries every class", () => {
    const state = shop();
    expect(edgeOf(state, "app", "replica").classes).toEqual(["read"]);
    expect("classes" in edgeOf(state, "app", "db")).toBe(false);
  });

  it("survives a JSON round trip, and the revived state steps the same", () => {
    const state = run(shop(), 5).state;
    const revived = JSON.parse(JSON.stringify(state)) as SimState;
    expect(revived).toEqual(state);
    expect(step(revived)).toEqual(step(state));
  });
});

describe("step: routing by class", () => {
  it("splits reads over the two edges that carry them and sends every write to the db", () => {
    const metrics = last(run(shop(), 20).metrics);
    // Well below capacity: everything offered is forwarded.
    expect(metrics.failedRps).toBe(0);
    expect(edgeMetrics(metrics, "app", "replica").firstAttemptRps).toBeCloseTo(270, 6);
    expect(edgeMetrics(metrics, "app", "db").firstAttemptRps).toBeCloseTo(270 + 60, 6);
    expect(metrics.nodes["replica"]?.arrivalsRps).toBeCloseTo(270, 6);
    expect(metrics.nodes["db"]?.arrivalsRps).toBeCloseTo(330, 6);
  });

  it("gives each node's arrivals as the sum over its incoming edges", () => {
    const metrics = last(run(shop(), 20).metrics);
    for (const id of ["app", "db", "replica"]) {
      const viaEdges = metrics.edges
        .filter((e) => e.to === id)
        .reduce((acc, e) => acc + e.firstAttemptRps + e.retryRps, 0);
      expect(viaEdges).toBeCloseTo(metrics.nodes[id]?.arrivalsRps ?? NaN, 9);
    }
  });

  it("traces reads over both edges and writes over the db only, with weights that sum to completedRps", () => {
    const metrics = last(run(shop(), 20).metrics);
    const shares = Object.fromEntries(
      metrics.paths.map((p) => [`${p.class}: ${p.nodes.join(">")}`, p.shareOfCompleted]),
    );
    expect(Object.keys(shares)).toEqual(["read: lb>app>db", "read: lb>app>replica", "write: lb>app>db"]);
    expect(shares["read: lb>app>db"]).toBeCloseTo(270 / 600, 9);
    expect(shares["read: lb>app>replica"]).toBeCloseTo(270 / 600, 9);
    expect(shares["write: lb>app>db"]).toBeCloseTo(60 / 600, 9);
    const total = metrics.paths.reduce((acc, p) => acc + p.shareOfCompleted, 0);
    expect(total).toBeCloseTo(1, 9);
  });

  it("puts the write latency on the write path and keeps the end-to-end latency within the paths' own", () => {
    const metrics = last(run(shop(), 20).metrics);
    const write = metrics.paths.find((p) => p.class === "write");
    expect(write?.nodes).toEqual(["lb", "app", "db"]);
    // Writes take longer at the app and the db than reads, so the write path is the slowest.
    const reads = metrics.paths.filter((p) => p.class === "read");
    for (const read of reads) expect(write?.p50Ms ?? 0).toBeGreaterThan(read.p50Ms);
    const p50s = metrics.paths.map((p) => p.p50Ms);
    expect(metrics.latency.p50Ms).toBeGreaterThanOrEqual(Math.min(...p50s));
    expect(metrics.latency.p50Ms).toBeLessThanOrEqual(Math.max(...p50s));
  });

  it("gives the same numbers as the old equal split when no edge has classes", () => {
    // Two edges out of the app that both carry every class: an equal split of both classes.
    const both = shop({
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db" },
        { from: "app", to: "replica" },
      ],
    });
    const metrics = last(run(both, 20).metrics);
    expect(edgeMetrics(metrics, "app", "replica").firstAttemptRps).toBeCloseTo(300, 6);
    expect(edgeMetrics(metrics, "app", "db").firstAttemptRps).toBeCloseTo(300, 6);
  });
});

describe("step: retries on a reads-only edge", () => {
  it("retries only reads, and only over that edge", () => {
    const down = withHealth(shop({ replicaRetries: 2 }), "replica", { status: "down", factor: 1 });
    const first = step(down);
    const onReplicaEdge = edgeOf(first.state, "app", "replica");
    const due = retriesDue(onReplicaEdge);
    expect(due.read).toBeCloseTo(270, 6);
    expect(due.write).toBe(0);

    const second = step(first.state);
    expect(edgeMetrics(second.metrics, "app", "replica").retryRps).toBeCloseTo(270, 6);
    expect(edgeMetrics(second.metrics, "app", "db").retryRps).toBe(0);
    // Writes never touch the replica, so its write retries stay at 0 on every attempt.
    for (const rates of edgeOf(second.state, "app", "replica").retriesInFlight) expect(rates.write).toBe(0);
  });
});

describe("step: retries when the target also gets writes over another edge", () => {
  it("still retries only reads over the reads-only edge", () => {
    const state = shop({
      edges: [
        { from: "lb", to: "app" },
        { from: "lb", to: "replica", classes: ["write"] },
        { from: "app", to: "db" },
        { from: "app", to: "replica", retries: 2, classes: ["read"] },
      ],
    });
    const first = step(withHealth(state, "replica", { status: "down", factor: 1 }));
    // Writes do fail at the replica (they came over lb -> replica).
    expect(edgeMetrics(first.metrics, "lb", "replica").firstAttemptRps).toBeGreaterThan(0);
    const due = retriesDue(edgeOf(first.state, "app", "replica"));
    expect(due.read).toBeGreaterThan(0);
    expect(due.write).toBe(0);
  });
});

describe("step: conservation with class edges", () => {
  it("holds over a run where the replica slows down, goes down and comes back, with retries", () => {
    const sum = (metrics: TickMetrics[], f: (m: TickMetrics) => number): number =>
      metrics.reduce((acc, m) => acc + f(m), 0);
    const phases: Array<[ComponentHealth, number]> = [
      [{ status: "up", factor: 1 }, 20],
      [{ status: "degraded", factor: 0.1 }, 20],
      [{ status: "down", factor: 1 }, 5],
      [{ status: "up", factor: 1 }, 30],
    ];
    const metrics: TickMetrics[] = [];
    let state = shop({ replicaRetries: 3 });
    for (const [health, ticks] of phases) {
      const phase = run(withHealth(state, "replica", health), ticks);
      metrics.push(...phase.metrics);
      state = phase.state;
    }
    const offered = sum(metrics, (m) => m.offeredRps.total);
    const completed = sum(metrics, (m) => m.completedRps);
    const failed = sum(metrics, (m) => m.failedRps);
    const backlog = Object.values(last(metrics).nodes).reduce((acc, n) => acc + n.backlog, 0);
    const inFlight = state.edges.reduce((acc, e) => acc + totalRate(retriesDue(e)), 0);
    expect(failed).toBeGreaterThan(0);
    expect(Math.abs(offered - (completed + failed + backlog + inFlight)) / offered).toBeLessThan(1e-9);
  });
});

describe("tracePaths: classes", () => {
  const leaf = (read: number, write: number): PathNodeInput => ({
    served: { read, write },
    forwarded: { read: 0, write: 0 },
    latency: { read: { p50Ms: 5, p99Ms: 20 }, write: { p50Ms: 10, p99Ms: 40 } },
  });
  const passThrough = (read: number, write: number): PathNodeInput => ({
    served: { read, write },
    forwarded: { read, write },
    latency: { read: { p50Ms: 1, p99Ms: 2 }, write: { p50Ms: 1, p99Ms: 2 } },
  });

  it("follows each class over only the edges that carry it", () => {
    const paths = tracePaths({
      entry: "app",
      order: ["app", "db", "replica"],
      nodes: new Map([
        ["app", passThrough(100, 10)],
        ["db", leaf(50, 10)],
        ["replica", leaf(50, 0)],
      ]),
      outEdges: new Map([
        [
          "app",
          [
            { from: "app", to: "db" },
            { from: "app", to: "replica", classes: ["read"] as const },
          ],
        ],
      ]),
      retries: [],
      tickSeconds: 1,
    });
    expect(paths.map((p) => [label(p), p.weightRps, p.p50Ms])).toEqual([
      ["read: app>db", 50, 6],
      ["read: app>replica", 50, 6],
      ["write: app>db", 10, 11],
    ]);
  });

  it("attributes a class a node serves without a route that carries it to a route of its own", () => {
    // The replica drains writes queued before its edge became reads-only.
    const paths = tracePaths({
      entry: "app",
      order: ["app", "db", "replica"],
      nodes: new Map([
        ["app", passThrough(100, 10)],
        ["db", leaf(0, 10)],
        ["replica", leaf(100, 4)],
      ]),
      outEdges: new Map([
        [
          "app",
          [
            { from: "app", to: "db", classes: ["write"] as const },
            { from: "app", to: "replica", classes: ["read"] as const },
          ],
        ],
      ]),
      retries: [],
      tickSeconds: 1,
    });
    expect(paths.map((p) => [label(p), p.weightRps])).toEqual([
      ["read: app>replica", 100],
      ["write: app>db", 10],
      ["write: replica", 4],
    ]);
  });
});

describe("addEdge", () => {
  it("adds an edge with its retries and classes, and nothing in flight", () => {
    const result = applied(
      applyOperation(shop(), { op: "addEdge", from: "lb", to: "replica", retries: 2, classes: ["read"] }),
    );
    expect(last(result.state.edges)).toEqual({
      from: "lb",
      to: "replica",
      retries: 2,
      retriesInFlight: [
        { read: 0, write: 0 },
        { read: 0, write: 0 },
      ],
      classes: ["read"],
    });
  });

  it("adds an edge for every class when no classes are given", () => {
    const result = applied(applyOperation(shop(), { op: "addEdge", from: "lb", to: "db" }));
    expect(last(result.state.edges)).toEqual({ from: "lb", to: "db", retries: 0, retriesInFlight: [] });
  });

  it.each<[string, Operation, string[]]>([
    ["a duplicate", { op: "addEdge", from: "app", to: "db" }, ['duplicate edge from "app" to "db"']],
    [
      "unknown nodes",
      { op: "addEdge", from: "nope", to: "gone" },
      ['from: unknown node "nope"', 'to: unknown node "gone"'],
    ],
    ["a cycle", { op: "addEdge", from: "db", to: "app" }, ["the edge would form a cycle"]],
    ["a loop onto itself", { op: "addEdge", from: "db", to: "db" }, ["the edge would form a cycle"]],
    [
      "an edge into the entry",
      { op: "addEdge", from: "app", to: "lb" },
      ['to: the entry node "lb" may not have incoming edges'],
    ],
    [
      "an empty classes list",
      { op: "addEdge", from: "lb", to: "db", classes: [] },
      ["classes: must name at least one request class"],
    ],
    [
      "a repeated class",
      { op: "addEdge", from: "lb", to: "db", classes: ["write", "write"] },
      ["classes: must not name a request class twice"],
    ],
  ])("rejects %s", (_, operation, errors) => {
    expect(rejected(applyOperation(shop(), operation))).toEqual(errors);
  });

  it("is checked at load in an incident", () => {
    const loaded = loadScenario(
      scenario({
        incidents: [{ atTick: 5, label: "Loop", operations: [{ op: "addEdge", from: "replica", to: "app" }] }],
      }),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.errors.map((e) => e.path)).toContain("incidents[0].operations[0]");
  });
});

describe("insertNode: classes", () => {
  const INSERT_CACHE_ON_REPLICA_EDGE: Operation = {
    op: "insertNode",
    node: { id: "cache", type: "cache", config: {} },
    from: "app",
    to: "replica",
  };
  const NO_NODE_ON_REPLICA_EDGE =
    "cannot put a node on edge app -> replica: it carries only read requests, " +
    "so the new node would have no edge for write requests";

  it("rejects an edge that carries only some classes, since the new node would have no edge for the rest", () => {
    expect(rejected(applyOperation(shop({ replicaRetries: 2 }), INSERT_CACHE_ON_REPLICA_EDGE))).toEqual([
      NO_NODE_ON_REPLICA_EDGE,
    ]);
  });

  it("rejects it in a list of operations, all or nothing", () => {
    const result = applyOperations(shop(), [
      { op: "setHealth", node: "db", health: "degraded", factor: 0.5 },
      INSERT_CACHE_ON_REPLICA_EDGE,
    ]);
    expect(rejected(result)).toEqual([`operations[1]: ${NO_NODE_ON_REPLICA_EDGE}`]);
  });

  it("rejects such a choice at run time with a 'rejected' event and leaves the state as it was", () => {
    const cacheReplica: ChoiceRecipe = {
      label: "Cache the replica",
      notes: [],
      isAvailable: () => true,
      operations: () => [INSERT_CACHE_ON_REPLICA_EDGE],
    };
    const state = { ...shop(), availableChoices: ["cacheReplica"] };
    const result = stepWith(state, [{ type: "choose", choiceId: "cacheReplica" }], (id) =>
      id === "cacheReplica" ? cacheReplica : undefined,
    );
    expect(result.metrics.events).toEqual([
      { kind: "rejected", text: `"Cache the replica" could not be applied: operations[0]: ${NO_NODE_ON_REPLICA_EDGE}` },
    ]);
    expect(result.state.nodes.map((n) => n.id)).toEqual(state.nodes.map((n) => n.id));
    expect(result.state.edges).toEqual(state.edges);
    expect(result.state.appliedChoices).toEqual([]);
  });

  it("rejects it at load in an incident", () => {
    const loaded = loadScenario(
      scenario({ incidents: [{ atTick: 5, label: "Cache", operations: [INSERT_CACHE_ON_REPLICA_EDGE] }] }),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) {
      expect(loaded.errors).toEqual([{ path: "incidents[0].operations[0]", message: NO_NODE_ON_REPLICA_EDGE }]);
    }
  });

  it("accepts an edge whose classes list every class, and leaves classes out on the new edges", () => {
    const state = shop({
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", classes: ["read", "write"] },
        { from: "app", to: "replica", classes: ["read"] },
      ],
    });
    const result = applied(
      applyOperation(state, { op: "insertNode", node: { id: "cache", type: "cache", config: {} }, from: "app", to: "db" }),
    );
    expect("classes" in edgeOf(result.state, "app", "cache")).toBe(false);
    expect(edgeOf(result.state, "cache", "db")).toMatchObject({ classes: ["read", "write"] });
  });

  it("leaves classes out when the old edge carried every class", () => {
    const result = applied(
      applyOperation(shop(), {
        op: "insertNode",
        node: { id: "cache", type: "cache", config: {} },
        from: "app",
        to: "db",
      }),
    );
    expect("classes" in edgeOf(result.state, "app", "cache")).toBe(false);
    expect("classes" in edgeOf(result.state, "cache", "db")).toBe(false);
  });
});

describe("graph check: every node with outgoing edges routes every class", () => {
  it("rejects a scenario whose node has edges, but none for writes", () => {
    const loaded = loadScenario(
      scenario({
        edges: [
          { from: "lb", to: "app" },
          { from: "app", to: "replica", classes: ["read"] },
        ],
      }),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.errors).toEqual([{ path: "architecture.edges", message: APP_HAS_NO_WRITE_EDGE }]);
  });

  it("accepts a reads-only and a writes-only edge side by side, and a leaf with no edges", () => {
    const loaded = loadScenario(
      scenario({
        edges: [
          { from: "lb", to: "app" },
          { from: "app", to: "db", classes: ["write"] },
          { from: "app", to: "replica", classes: ["read"] },
        ],
      }),
    );
    expect(loaded.ok).toBe(true);
  });

  it("rejects an incident that leaves a node without an edge for some class", () => {
    const loaded = loadScenario(
      scenario({
        incidents: [{ atTick: 5, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] }],
      }),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.errors).toEqual([{ path: "incidents[0]", message: APP_HAS_NO_WRITE_EDGE }]);
  });

  it("checks an incident as a whole, so it may pass through a gap on its way", () => {
    const loaded = loadScenario(
      scenario({
        incidents: [
          {
            atTick: 5,
            label: "Rewire",
            operations: [
              { op: "removeEdge", from: "app", to: "db" },
              { op: "addEdge", from: "app", to: "db", retries: 1 },
            ],
          },
        ],
      }),
    );
    expect(loaded.ok).toBe(true);
  });

  it("rejects a change that leaves a gap, all or nothing", () => {
    const state = shop();
    const result = applyOperations(state, [
      { op: "setHealth", node: "db", health: "degraded", factor: 0.5 },
      { op: "removeEdge", from: "app", to: "db" },
    ]);
    expect(rejected(result)).toEqual([`operations: ${APP_HAS_NO_WRITE_EDGE}`]);
  });

  it("accepts a change that closes its own gap", () => {
    const result = applied(
      applyOperations(shop(), [
        { op: "removeEdge", from: "app", to: "db" },
        { op: "addEdge", from: "app", to: "db" },
      ]),
    );
    expect(result.state.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["lb>app", "app>replica", "app>db"]);
  });

  it("rejects such a choice at run time with a 'rejected' event and leaves the state as it was", () => {
    const cut: ChoiceRecipe = {
      label: "Cut the db off",
      notes: [],
      isAvailable: () => true,
      operations: () => [{ op: "removeEdge", from: "app", to: "db" }],
    };
    const state = { ...shop(), availableChoices: ["cut"] };
    const result = stepWith(state, [{ type: "choose", choiceId: "cut" }], (id) => (id === "cut" ? cut : undefined));
    expect(result.metrics.events).toEqual([
      { kind: "rejected", text: `"Cut the db off" could not be applied: operations: ${APP_HAS_NO_WRITE_EDGE}` },
    ]);
    expect(result.state.edges).toEqual(state.edges);
    expect(result.state.appliedChoices).toEqual([]);
  });

  it("rejects such an incident in a revived state at run time with a 'rejected' event", () => {
    const state: SimState = {
      ...shop(),
      incidents: [{ atTick: 0, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] }],
    };
    const result = step(state);
    expect(result.metrics.events.map((e) => e.kind)).toEqual(["incident", "rejected"]);
    expect(result.state.edges).toEqual(state.edges);
  });

  it("refuses a revived state with a gap as corrupt", () => {
    const state = shop();
    const corrupt: SimState = {
      ...state,
      edges: state.edges.map((e) => (e.to === "db" ? { ...e, classes: ["read"] } : e)),
    };
    expect(() => step(corrupt)).toThrow(`corrupt simulation state: ${APP_HAS_NO_WRITE_EDGE}`);
  });

  it("refuses a revived state with a gap even if this tick's choice would close it", () => {
    const state = shop();
    const corrupt: SimState = {
      ...state,
      availableChoices: ["rewire"],
      edges: state.edges.map((e) => (e.to === "db" ? { ...e, classes: ["read"] } : e)),
    };
    const rewire: ChoiceRecipe = {
      label: "Send every class to the db",
      notes: [],
      isAvailable: () => true,
      operations: () => [
        { op: "removeEdge", from: "app", to: "db" },
        { op: "addEdge", from: "app", to: "db" },
      ],
    };
    const choices = (id: string): ChoiceRecipe | undefined => (id === "rewire" ? rewire : undefined);
    // The choice on its own is fine: it closes the gap.
    expect(applyOperations(corrupt, rewire.operations(corrupt)).ok).toBe(true);
    expect(() => stepWith(corrupt, [{ type: "choose", choiceId: "rewire" }], choices)).toThrow(
      `corrupt simulation state: ${APP_HAS_NO_WRITE_EDGE}`,
    );
  });

  it.each<[string, unknown]>([
    ["an empty list", []],
    ["a repeated class", ["read", "read"]],
    ["an unknown class", ["delete"]],
    ["not a list", "read"],
  ])("refuses a revived edge whose classes is %s", (_, classes) => {
    const state = shop();
    const corrupt = {
      ...state,
      edges: state.edges.map((e) => (e.to === "replica" ? { ...e, classes } : e)),
    } as SimState;
    expect(() => step(corrupt)).toThrow("corrupt simulation state: edge app -> replica has invalid classes");
  });
});

describe("graph check: the class that is missing", () => {
  it("rejects a node whose edges carry writes only", () => {
    const loaded = loadScenario(
      scenario({
        edges: [
          { from: "lb", to: "app" },
          { from: "app", to: "db", classes: ["write"] },
        ],
      }),
    );
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) {
      expect(loaded.errors).toEqual([
        { path: "architecture.edges", message: 'node "app" has outgoing edges, but none that carries read requests' },
      ]);
    }
  });
});

describe("addEdge in an incident, at load", () => {
  const errorsFor = (operations: Operation[]) => {
    const loaded = loadScenario(scenario({ incidents: [{ atTick: 5, label: "Change", operations }] }));
    return loaded.ok ? [] : loaded.errors;
  };

  it("rejects a duplicate edge", () => {
    expect(errorsFor([{ op: "addEdge", from: "app", to: "db" }])).toEqual([
      { path: "incidents[0].operations[0]", message: 'duplicate edge from "app" to "db"' },
    ]);
  });

  it("rejects an edge into the entry node", () => {
    expect(errorsFor([{ op: "addEdge", from: "app", to: "lb" }]).map((e) => e.path)).toContain(
      "incidents[0].operations[0].to",
    );
  });
});

describe("tracePaths: classes where routes meet", () => {
  const node = (served: [number, number], forwards: boolean): PathNodeInput => ({
    served: { read: served[0], write: served[1] },
    forwarded: forwards ? { read: served[0], write: served[1] } : { read: 0, write: 0 },
    latency: { read: { p50Ms: 1, p99Ms: 2 }, write: { p50Ms: 1, p99Ms: 2 } },
  });
  const trace = (order: string[], nodes: Array<[string, PathNodeInput]>, edges: EdgeInput[]) =>
    tracePaths({
      entry: order[0] ?? "",
      order,
      nodes: new Map(nodes),
      outEdges: new Map(
        order.map((id) => [
          id,
          edges
            .filter((e) => e.from === id)
            .map((e) => ({ from: e.from, to: e.to, classes: e.classes as Array<"read" | "write"> | undefined })),
        ]),
      ),
      retries: [],
      tickSeconds: 1,
    });

  it("splits a class only over the edges that carry it, so routes meeting again keep their weights", () => {
    // a sends all 100 writes to db; b has two edges but only b -> db carries writes.
    const paths = trace(
      ["lb", "a", "b", "db", "replica"],
      [
        ["lb", node([200, 200], true)],
        ["a", node([100, 100], true)],
        ["b", node([100, 100], true)],
        ["db", node([150, 200], false)],
        ["replica", node([50, 0], false)],
      ],
      [
        { from: "lb", to: "a" },
        { from: "lb", to: "b" },
        { from: "a", to: "db" },
        { from: "b", to: "db" },
        { from: "b", to: "replica", classes: ["read"] },
      ],
    );
    expect(paths.map((p) => [label(p), p.weightRps])).toEqual([
      ["read: lb>a>db", 100],
      ["read: lb>b>db", 50],
      ["read: lb>b>replica", 50],
      ["write: lb>a>db", 100],
      ["write: lb>b>db", 100],
    ]);
  });

  it("stays a reads-only route after a later edge that carries every class", () => {
    const paths = trace(
      ["app", "proxy", "db"],
      [
        ["app", node([100, 10], true)],
        ["proxy", node([50, 0], true)],
        ["db", node([100, 10], false)],
      ],
      [
        { from: "app", to: "db" },
        { from: "app", to: "proxy", classes: ["read"] },
        { from: "proxy", to: "db" },
      ],
    );
    expect(paths.map((p) => label(p))).toEqual(["read: app>db", "read: app>proxy>db", "write: app>db"]);
  });
});

describe("step: conservation with class edges under overload", () => {
  it("holds with db and replica overloaded, retries on both edges, then with the replica edge removed", () => {
    const sum = (metrics: TickMetrics[], f: (m: TickMetrics) => number): number =>
      metrics.reduce((acc, m) => acc + f(m), 0);
    const input = scenario({
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", retries: 2 },
        { from: "app", to: "replica", retries: 3, classes: ["read"] },
      ],
      incidents: [{ atTick: 40, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "replica" }] }],
    }) as { load: { users: { users: number } }; architecture: { nodes: Array<{ config: object }> } };
    input.load.users.users = 8000;
    const appNode = input.architecture.nodes[1];
    if (appNode !== undefined) appNode.config = { servers: 100, serviceTimeMs: { read: 2, write: 4 } };
    const loaded = loadScenario(input);
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
    const created = createSimulation(loaded.scenario);
    if (!created.ok) throw new Error(JSON.stringify(created.errors));

    const before = run(created.state, 40);
    // Both are overloaded and retrying, and nothing of the writes goes to the replica.
    expect(last(before.metrics).nodes["db"]?.failedRps).toBeGreaterThan(0);
    expect(last(before.metrics).nodes["replica"]?.failedRps).toBeGreaterThan(0);
    for (const rates of edgeOf(before.state, "app", "replica").retriesInFlight) expect(rates.write).toBe(0);
    expect(totalRate(retriesDue(edgeOf(before.state, "app", "replica")))).toBeGreaterThan(0);

    const after = run(before.state, 40);
    const metrics = [...before.metrics, ...after.metrics];
    const offered = sum(metrics, (m) => m.offeredRps.total);
    const completed = sum(metrics, (m) => m.completedRps);
    const failed = sum(metrics, (m) => m.failedRps);
    const backlog = Object.values(last(metrics).nodes).reduce((acc, n) => acc + n.backlog, 0);
    const inFlight = after.state.edges.reduce((acc, e) => acc + totalRate(retriesDue(e)), 0);
    expect(Math.abs(offered - (completed + failed + backlog + inFlight)) / offered).toBeLessThan(1e-9);
  });
});
