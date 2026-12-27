// The limits from scenario/limits.ts, as the core enforces them at run time:
// addNode and insertNode reject an operation that would break them, and
// `step` refuses a (revived) state that already breaks them.

import { describe, expect, it } from "vitest";

import { loadScenario } from "../scenario/load.ts";
import {
  countRoutes,
  MAX_EDGES,
  MAX_ID_LENGTH,
  MAX_INCIDENTS,
  MAX_NODES,
  MAX_OPERATIONS_PER_INCIDENT,
  MAX_REQUESTS_PER_USER_PER_SECOND,
  MAX_ROUTES,
  MAX_USERS,
} from "../scenario/limits.ts";
import type { Operation } from "../scenario/operation.ts";
import { MAX_TRAFFIC_MULTIPLIER, type ChoiceRecipe } from "./changes.ts";
import { createSimulation } from "./create.ts";
import { topologicalOrder } from "./graph.ts";
import { applyOperation, applyOperations, describeOperationErrors, type ApplyOperationResult } from "./operations.ts";
import { tracePaths, type PathNodeInput, type RetryArrival } from "./paths.ts";
import type { EdgeState, NodeState, SimState } from "./state.ts";
import { step } from "./step.ts";

const ROUTE_MESSAGE =
  `the graph is too branchy: more than ${MAX_ROUTES} routes through it ` +
  "(each partial route from the entry, and each retried variant, counts once)";

/**
 * A ladder of k layers of two app servers behind "lb" (see
 * scenario/limits.test.ts): countRoutes gives 2^(k+1) - 1, counting the
 * partial routes into every node.
 */
function ladderScenario(k: number) {
  const layer = (i: number): string[] => [`a${i}`, `b${i}`];
  const nodes = [{ id: "lb", type: "loadBalancer", config: {} }];
  const edges: Array<{ from: string; to: string }> = [];
  let previous = ["lb"];
  for (let i = 1; i <= k; i++) {
    for (const id of layer(i)) nodes.push({ id, type: "appServer", config: {} });
    for (const from of previous) for (const to of layer(i)) edges.push({ from, to });
    previous = layer(i);
  }
  return {
    formatVersion: 1,
    id: "ladder",
    title: "Ladder",
    summary: "Chained diamonds.",
    app: { name: "Shop", requestClasses: { read: "Browse", write: "Buy" } },
    timeline: { durationTicks: 10 },
    architecture: { nodes, edges, entry: "lb" },
    load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [] as unknown[],
    availableChoices: ["grow"],
  };
}

function created(input: unknown): SimState {
  const loaded = loadScenario(input);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const result = createSimulation(loaded.scenario);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.state;
}

/** The largest ladder within MAX_ROUTES: 2^(K+1) - 1 <= MAX_ROUTES. */
const K = Math.floor(Math.log2(MAX_ROUTES + 1)) - 1;

/** The largest ladder within MAX_NODES (2k + 1 <= MAX_NODES): far over MAX_ROUTES. */
const TALLEST = Math.floor((MAX_NODES - 1) / 2);

function rejected(result: ApplyOperationResult): string[] {
  if (result.ok) throw new Error("expected the operation to be rejected");
  return result.errors.map((e) => (e.path === "" ? e.message : `${e.path}: ${e.message}`));
}

const appServer = (id: string) => ({ id, type: "appServer", config: {} });

/**
 * `count` addNodes that hang layers of two app servers below `x0` and `y0`,
 * each new node linked from both nodes of the layer above: the routes double
 * with every layer.
 */
function fullyLinkedLayers(x0: string, y0: string, count: number): Operation[] {
  const operations: Operation[] = [];
  for (let i = 1; operations.length < count; i++) {
    const above = i === 1 ? [x0, y0] : [`x${i - 1}`, `y${i - 1}`];
    for (const id of [`x${i}`, `y${i}`]) {
      if (operations.length < count) operations.push({ op: "addNode", node: appServer(id), edges: above.map((from) => ({ from, to: id })) });
    }
  }
  return operations;
}

/** A copy of the state's graph with `extra` app servers added (no edges), bypassing the checks. */
function withExtraNodes(state: SimState, extra: number): SimState {
  const template = state.nodes.find((n) => n.id === "a1");
  if (template === undefined) throw new Error("no a1");
  const nodes: NodeState[] = Array.from({ length: extra }, (_, i) => ({ ...template, id: `extra${i}` }));
  return { ...state, nodes: [...state.nodes, ...nodes] };
}

describe("limits at run time: addNode and insertNode", () => {
  it("the largest ladder within the cap runs", () => {
    expect(2 ** (K + 1) - 1).toBeLessThanOrEqual(MAX_ROUTES);
    expect(2 ** (K + 2) - 1).toBeGreaterThan(MAX_ROUTES);
    let state = created(ladderScenario(K));
    for (let i = 0; i < 3; i++) {
      const result = step(state, [], () => undefined);
      expect(result.metrics.completedRps).toBeGreaterThan(0);
      // Paths end at the 2 leaves of the last layer, 2^(K-1) routes into each, for reads and writes.
      expect(result.metrics.paths.length).toBeLessThanOrEqual(2 * MAX_ROUTES);
      state = result.state;
    }
  });

  it("rejects an addNode that would exceed the route cap", () => {
    const state = created(ladderScenario(K));
    const operation: Operation = { op: "addNode", node: appServer("end"), edges: [{ from: `a${K}`, to: "end" }, { from: `b${K}`, to: "end" }] };
    expect(rejected(applyOperation(state, operation))).toEqual([ROUTE_MESSAGE]);
  });

  it("rejects an addNode whose retries would exceed the route cap", () => {
    const state = created(ladderScenario(K));
    // 2^(K+1) - 1 routes; a leaf on aK alone adds aK's 2^(K-1) routes, each in 1 + 5 variants.
    const operation: Operation = { op: "addNode", node: appServer("end"), edges: [{ from: `a${K}`, to: "end", retries: 5 }] };
    expect(rejected(applyOperation(state, operation))).toEqual([ROUTE_MESSAGE]);
  });

  it("rejects an insertNode that would exceed the route cap", () => {
    const state = created(ladderScenario(K));
    // The new node on a(K-1) -> aK carries a(K-1)'s 2^(K-2) routes, and aK keeps
    // its own: 2^(K+1) - 1 + 2^(K-2) > MAX_ROUTES.
    const operation: Operation = { op: "insertNode", node: appServer("mid"), from: `a${K - 1}`, to: `a${K}` };
    expect(rejected(applyOperation(state, operation))).toEqual([ROUTE_MESSAGE]);
  });

  // The reproduction from review: a revived state with retries -1e15 on one
  // edge made the route count hugely negative, so every addNode passed.
  it("is not fooled by negative retries on an edge upstream", () => {
    const base = created(ladderScenario(K));
    const state: SimState = { ...base, edges: base.edges.map((edge, i) => (i === 0 ? { ...edge, retries: -1e15 } : edge)) };
    const operation: Operation = { op: "addNode", node: appServer("end"), edges: [{ from: `a${K}`, to: "end" }, { from: `b${K}`, to: "end" }] };
    expect(rejected(applyOperation(state, operation))).toEqual([ROUTE_MESSAGE]);
    // ...and neither is an incident that builds fully linked layers: its first addNode is already too many.
    const layered = applyOperations(state, fullyLinkedLayers(`a${K}`, `b${K}`, MAX_OPERATIONS_PER_INCIDENT));
    expect(rejected(layered)).toEqual([`operations[0]: ${ROUTE_MESSAGE}`]);
  });

  it("rejects an addNode past MAX_NODES", () => {
    const state = withExtraNodes(created(ladderScenario(1)), MAX_NODES - 3);
    expect(state.nodes).toHaveLength(MAX_NODES);
    expect(rejected(applyOperation(state, { op: "addNode", node: appServer("one-more"), edges: [] }))).toEqual([
      `the graph would have more than ${MAX_NODES} nodes`,
    ]);
  });

  it("rejects an insertNode past MAX_EDGES, before looking at the edges themselves", () => {
    // Every edge adds at least one route, so a valid graph within MAX_ROUTES
    // has fewer than MAX_EDGES edges: the edge cap is a cheap first guard.
    // To reach it, this state repeats one edge; the size check runs first.
    const state: SimState = {
      ...created(ladderScenario(1)),
      edges: [
        { from: "lb", to: "b1", retries: 0, retriesInFlight: [] },
        ...Array.from({ length: MAX_EDGES - 1 }, (): EdgeState => ({ from: "lb", to: "a1", retries: 0, retriesInFlight: [] })),
      ],
    };
    expect(rejected(applyOperation(state, { op: "insertNode", node: appServer("mid"), from: "lb", to: "b1" }))).toEqual([
      `the graph would have more than ${MAX_EDGES} edges`,
    ]);
  });

  it("rejects an addEdge that would exceed the route cap", () => {
    const base = created(ladderScenario(K));
    // A node no edge reaches yet, so it adds no route until the edge does.
    const spare = applyOperation(base, { op: "addNode", node: appServer("end"), edges: [] });
    if (!spare.ok) throw new Error(describeOperationErrors(spare.errors));
    // aK's 2^(K-1) routes, each in 1 + 5 variants.
    const operation: Operation = { op: "addEdge", from: `a${K}`, to: "end", retries: 5 };
    expect(rejected(applyOperation(spare.state, operation))).toEqual([ROUTE_MESSAGE]);
  });

  it("rejects an addEdge past MAX_EDGES, before looking at the edges themselves", () => {
    const state: SimState = {
      ...created(ladderScenario(1)),
      edges: Array.from({ length: MAX_EDGES }, (): EdgeState => ({ from: "lb", to: "a1", retries: 0, retriesInFlight: [] })),
    };
    expect(rejected(applyOperation(state, { op: "addEdge", from: "lb", to: "b1" }))).toEqual([
      `the graph would have more than ${MAX_EDGES} edges`,
    ]);
  });

  it("gives a rejected event when a choice's operations would exceed the route cap", () => {
    const state = created(ladderScenario(K));
    const grow: ChoiceRecipe = {
      label: "Grow",
      notes: [],
      isAvailable: () => true,
      operations: () => [{ op: "addNode", node: appServer("end"), edges: [{ from: `a${K}`, to: "end" }, { from: `b${K}`, to: "end" }] }],
    };
    const result = step(state, [{ type: "choose", choiceId: "grow" }], (id) => (id === "grow" ? grow : undefined));
    expect(result.metrics.events).toContainEqual({ kind: "rejected", text: expect.stringContaining(ROUTE_MESSAGE) as string });
    expect(result.state.nodes).toHaveLength(state.nodes.length);
  });

  it("still accepts an addNode within the caps", () => {
    const state = created(ladderScenario(1));
    const result = applyOperation(state, { op: "addNode", node: appServer("end"), edges: [{ from: "a1", to: "end" }] });
    if (!result.ok) throw new Error(describeOperationErrors(result.errors));
    expect(result.state.nodes).toHaveLength(4);
  });
});

describe("limits at run time: step's backstop", () => {
  /** A ladder's graph, built straight into a state, as a hand-edited saved state could be. */
  function revivedLadder(k: number): SimState {
    const small = created(ladderScenario(1));
    const template = small.nodes.find((n) => n.id === "a1");
    const lb = small.nodes.find((n) => n.id === "lb");
    if (template === undefined || lb === undefined) throw new Error("missing nodes");
    const layer = (i: number): string[] => [`a${i}`, `b${i}`];
    const nodes: NodeState[] = [lb];
    const edges: EdgeState[] = [];
    let previous = ["lb"];
    for (let i = 1; i <= k; i++) {
      for (const id of layer(i)) nodes.push({ ...template, id });
      for (const from of previous) for (const to of layer(i)) edges.push({ from, to, retries: 0, retriesInFlight: [] });
      previous = layer(i);
    }
    return JSON.parse(JSON.stringify({ ...small, nodes, edges })) as SimState;
  }

  it("throws 'corrupt simulation state: too many routes' instead of tracing exponentially many paths", () => {
    const state = revivedLadder(TALLEST);
    expect(state.nodes.length).toBeLessThanOrEqual(MAX_NODES);
    expect(() => step(state, [], () => undefined)).toThrow("corrupt simulation state: too many routes");
  });

  // addNode and insertNode check the whole graph they produce, and removing
  // never adds a route to an acyclic graph. But countRoutes leaves out nodes
  // on a cycle and downstream of one, and a revived state may have a cycle:
  // removing an edge of it brings them back. Only the check after the
  // changes, on the graph that is actually traced, catches that.
  it("checks the graph again after the changes, before tracing it", () => {
    const base = revivedLadder(TALLEST);
    // a2 -> a1 closes the cycle a1 -> a2 -> a1, which hides a1, a2 and
    // everything below them from the count.
    const back: EdgeState = { from: "a2", to: "a1", retries: 0, retriesInFlight: [] };
    const remove: Operation = { op: "removeEdge", from: "a2", to: "a1" };
    const state: SimState = {
      ...base,
      edges: [...base.edges, back],
      incidents: [{ atTick: base.tick, label: "break the cycle", operations: [remove] }],
    };
    const counted = (s: SimState): number => countRoutes(s.nodes.map((n) => n.id), s.edges, s.entry);
    // Within the cap before, and the removeEdge itself is accepted...
    expect(counted(state)).toBeLessThanOrEqual(MAX_ROUTES);
    const after = applyOperation(state, remove);
    if (!after.ok) throw new Error(describeOperationErrors(after.errors));
    // ...but the graph it gives is far over it, so step throws instead of tracing it.
    expect(counted(after.state)).toBeGreaterThan(MAX_ROUTES);
    expect(() => step(state, [], () => undefined)).toThrow("corrupt simulation state: too many routes");
  });

  it("throws for a negative or malformed `retries`, or a `retriesInFlight` that is not a list", () => {
    const state = created(ladderScenario(1));
    const message = "corrupt simulation state: edge lb -> a1 has invalid retries";
    const withEdge0 = (patch: Record<string, unknown>): SimState =>
      ({ ...state, edges: state.edges.map((edge, i) => (i === 0 ? { ...edge, ...patch } : edge)) });
    for (const patch of [{ retries: -1e15 }, { retries: -1 }, { retries: undefined }, { retries: "2" }, { retries: NaN }, { retries: 1.5 }, { retriesInFlight: {} }]) {
      expect(() => step(withEdge0(patch), [], () => undefined)).toThrow(message);
    }
  });

  it("throws for too many incidents, or too many operations in one", () => {
    const state = created(ladderScenario(1));
    const incident = { atTick: 1_000, label: "later", operations: [] };
    const tooMany: SimState = { ...state, incidents: Array.from({ length: MAX_INCIDENTS + 1 }, () => incident) };
    expect(() => step(tooMany, [], () => undefined)).toThrow("corrupt simulation state: too many incidents");
    const atCap: SimState = { ...state, incidents: Array.from({ length: MAX_INCIDENTS }, () => incident) };
    expect(() => step(atCap, [], () => undefined)).not.toThrow();

    const setHealth: Operation = { op: "setHealth", node: "lb", health: "up" };
    const long = (n: number): SimState => ({
      ...state,
      incidents: [incident, { ...incident, operations: Array.from({ length: n }, () => setHealth) }],
    });
    expect(() => step(long(MAX_OPERATIONS_PER_INCIDENT + 1), [], () => undefined)).toThrow(
      "corrupt simulation state: incident 1 has too many operations",
    );
    expect(() => step(long(MAX_OPERATIONS_PER_INCIDENT), [], () => undefined)).not.toThrow();
  });

  it("throws for a node id or type, or an edge end, longer than MAX_ID_LENGTH", () => {
    const state = created(ladderScenario(1));
    const long = "x".repeat(MAX_ID_LENGTH + 1);
    const renamed = (from: string, to: string): SimState => ({
      ...state,
      entry: state.entry === from ? to : state.entry,
      nodes: state.nodes.map((n) => (n.id === from ? { ...n, id: to } : n)),
      edges: state.edges.map((e) => ({ ...e, from: e.from === from ? to : e.from, to: e.to === from ? to : e.to })),
    });
    expect(() => step(renamed("a1", long), [], () => undefined)).toThrow("corrupt simulation state: node 1 has an invalid id");
    expect(() => step(renamed("a1", "x".repeat(MAX_ID_LENGTH)), [], () => undefined)).not.toThrow();
    const longType: SimState = { ...state, nodes: state.nodes.map((n, i) => (i === 1 ? { ...n, type: long } : n)) };
    expect(() => step(longType, [], () => undefined)).toThrow("corrupt simulation state: node 1 has an invalid type");
    const longEnd: SimState = { ...state, edges: state.edges.map((e, i) => (i === 0 ? { ...e, to: long } : e)) };
    expect(() => step(longEnd, [], () => undefined)).toThrow("corrupt simulation state: edge 0 has an invalid end");
  });

  // state.ts promises that retriesInFlight is always `retries` long, and
  // every operation keeps it so (operations.test.ts). paths.ts makes one
  // attempt per retry in flight, so a longer list would hide routes from the
  // count: it is rejected as corrupt.
  it("throws when an edge's retries in flight do not match its retries", () => {
    const state = created(ladderScenario(1));
    const withEdge0 = (retries: number, inFlight: number): SimState => ({
      ...state,
      edges: state.edges.map((edge, i) =>
        i === 0 ? { ...edge, retries, retriesInFlight: Array.from({ length: inFlight }, () => ({ read: 0, write: 0 })) } : edge,
      ),
    });
    expect(() => step(withEdge0(0, 50), [], () => undefined)).toThrow(
      "corrupt simulation state: edge lb -> a1 has 50 retries in flight, but its retries is 0 (the two must match)",
    );
    expect(() => step(withEdge0(3, 1), [], () => undefined)).toThrow(
      "corrupt simulation state: edge lb -> a1 has 1 retries in flight, but its retries is 3 (the two must match)",
    );
    expect(() => step(withEdge0(3, 3), [], () => undefined)).not.toThrow();
  });

  it("throws for too many nodes or edges", () => {
    const state = created(ladderScenario(1));
    expect(() => step(withExtraNodes(state, MAX_NODES), [], () => undefined)).toThrow("corrupt simulation state: too many nodes");
    const edges = Array.from({ length: MAX_EDGES + 1 }, (): EdgeState => ({ from: "lb", to: "a1", retries: 0, retriesInFlight: [] }));
    expect(() => step({ ...state, edges }, [], () => undefined)).toThrow("corrupt simulation state: too many edges");
  });
});

// paths.ts claims that countRoutes counts exactly the routes and retried
// variants it can make (the safety argument for MAX_ROUTES). Here every rate
// is above 0, so every route and variant carries traffic and is listed.
describe("countRoutes matches the paths traced", () => {
  it("counts exactly the read paths of a graph with two diamonds, retries of 1, 2 and 3, and an unreached node", () => {
    // lb -> {a, b} -> c -> {d, e} -> f, plus "lone", which no route reaches, -> f.
    const ids = ["lb", "a", "b", "c", "d", "e", "f", "lone"];
    const edges: EdgeState[] = [
      { from: "lb", to: "a", retries: 1 },
      { from: "lb", to: "b", retries: 0 },
      { from: "a", to: "c", retries: 0 },
      { from: "b", to: "c", retries: 2 },
      { from: "c", to: "d", retries: 0 },
      { from: "c", to: "e", retries: 3 },
      { from: "d", to: "f", retries: 0 },
      { from: "e", to: "f", retries: 0 },
      { from: "lone", to: "f", retries: 0 },
    ].map((edge) => ({ ...edge, retriesInFlight: Array.from({ length: edge.retries }, () => ({ read: 1, write: 1 })) }));

    const outEdges = new Map(ids.map((id) => [id, edges.filter((e) => e.from === id)]));
    // Every node serves 10 of each class and completes some: it forwards 5 if it has edges, else nothing.
    const nodes = new Map<string, PathNodeInput>(
      ids.map((id) => {
        const forwarded = (outEdges.get(id) ?? []).length > 0 ? 5 : 0;
        const latency = { p50Ms: 1, p99Ms: 2 };
        return [id, { served: { read: 10, write: 10 }, forwarded: { read: forwarded, write: forwarded }, latency: { read: latency, write: latency } }];
      }),
    );
    const retries: RetryArrival[] = edges.flatMap((edge) =>
      edge.retriesInFlight.map((rates, k) => ({ from: edge.from, to: edge.to, attempt: k + 1, rates })),
    );
    const paths = tracePaths({ entry: "lb", order: topologicalOrder(ids, edges), nodes, outEdges, retries, tickSeconds: 1 });

    const reads = paths.filter((path) => path.class === "read");
    expect(reads.every((path) => path.weightRps > 0)).toBe(true);
    expect(reads).toHaveLength(countRoutes(ids, edges, "lb"));
    // By hand: lb 1, a 1 + 1, b 1, c 2 + 3, d 5, e 5 + 6, f 5 + 11 + 1, lone 1.
    expect(reads).toHaveLength(43);
  });
});

describe("limits at run time: load and servers", () => {
  it("keeps the offered rate finite with every load number at its cap", () => {
    const input = {
      ...ladderScenario(1),
      load: { users: { pattern: "steady", users: MAX_USERS }, requestsPerUserPerSecond: MAX_REQUESTS_PER_USER_PER_SECOND, readRatio: 0.9 },
    };
    const result = step(created(input), [{ type: "setTraffic", multiplier: MAX_TRAFFIC_MULTIPLIER }], () => undefined);
    const offered = MAX_USERS * MAX_REQUESTS_PER_USER_PER_SECOND * MAX_TRAFFIC_MULTIPLIER;
    expect(Number.isFinite(offered)).toBe(true);
    expect(result.metrics.offeredRps.total).toBeCloseTo(offered, -3);
    // A real overload, not a healthy-looking run.
    expect(result.metrics.errorRate).toBeGreaterThan(0.99);
  });

  // The configs cap servers at MAX_SERVERS, but a hand-edited revived state
  // can hold any number. The Erlang C recurrence takes one step per server,
  // so before queueing.ts's ERLANG_C_MAX_SERVERS guard, 1e15 servers never
  // finished a tick.
  it("finishes a tick quickly for a revived state with 1e15 servers", { timeout: 1000 }, () => {
    const state = created(ladderScenario(1));
    const huge: SimState = {
      ...state,
      nodes: state.nodes.map((n) => (n.type === "appServer" ? { ...n, config: { ...(n.config as object), servers: 1e15 } } : n)),
    };
    let next = huge;
    for (let i = 0; i < 3; i++) {
      const result = step(next, [], () => undefined);
      expect(result.metrics.completedRps).toBeGreaterThan(0);
      expect(result.metrics.errorRate).toBe(0);
      next = result.state;
    }
  });
});
