import { describe, expect, it } from "vitest";

import { formatScenarioError } from "./errors.ts";
import {
  countRoutes,
  MAX_ADD_NODE_EDGES,
  MAX_AVAILABLE_CHOICES,
  MAX_DURATION_TICKS,
  MAX_EDGES,
  MAX_ID_LENGTH,
  MAX_INCIDENTS,
  MAX_NODES,
  MAX_OPERATIONS_PER_INCIDENT,
  MAX_REQUESTS_PER_USER_PER_SECOND,
  MAX_ROUTES,
  MAX_USERS,
} from "./limits.ts";
import { createSimulation } from "../simulation/create.ts";
import { loadScenario, type LoadScenarioResult } from "./load.ts";

const ROUTE_MESSAGE =
  `the graph is too branchy: more than ${MAX_ROUTES} routes through it ` +
  "(each partial route from the entry, and each retried variant, counts once)";

interface Edge {
  from: string;
  to: string;
  retries?: number;
}

/**
 * A "ladder" of k layers behind the entry "lb": each layer has two app
 * servers, and every node is linked to both nodes of the next layer. Layer i
 * (from 1) has 2^(i-1) partial routes into each node, so countRoutes gives
 * 2^(k+1) - 1 (1 + 2 + 4 + ... over the layers), from 2k + 1 nodes.
 */
function ladder(k: number): { nodes: Array<{ id: string; type: string; config: object }>; edges: Edge[] } {
  const layer = (i: number): string[] => [`a${i}`, `b${i}`];
  const nodes = [{ id: "lb", type: "loadBalancer", config: {} }];
  const edges: Edge[] = [];
  let previous = ["lb"];
  for (let i = 1; i <= k; i++) {
    for (const id of layer(i)) nodes.push({ id, type: "appServer", config: {} });
    for (const from of previous) for (const to of layer(i)) edges.push({ from, to });
    previous = layer(i);
  }
  return { nodes, edges };
}

/** A valid scenario with the given graph (entry "lb"), no incidents and no choices. */
function scenario(graph: { nodes: unknown[]; edges: unknown[] }) {
  return {
    formatVersion: 1,
    id: "limits-test",
    title: "Limits test",
    summary: "A graph near the limits.",
    app: { name: "Shop", requestClasses: { read: "Browse", write: "Buy" } },
    timeline: { durationTicks: 10 },
    architecture: { nodes: graph.nodes, edges: graph.edges, entry: "lb" },
    load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [] as unknown[],
    availableChoices: [] as unknown[],
  };
}

function errorsOf(result: LoadScenarioResult): string[] {
  if (result.ok) throw new Error("expected the scenario to be rejected");
  return result.errors.map(formatScenarioError);
}

/** The errors from replaying a loaded scenario's incidents, which createSimulation does. */
function incidentErrorsOf(input: unknown): string[] {
  const loaded = loadScenario(input);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const created = createSimulation(loaded.scenario);
  return created.ok ? [] : created.errors.map(formatScenarioError);
}

/** The largest ladder within MAX_ROUTES: 2^(k+1) - 1 <= MAX_ROUTES. */
const LARGEST_LADDER = Math.floor(Math.log2(MAX_ROUTES + 1)) - 1;

/** The largest ladder within MAX_NODES (2k + 1 <= MAX_NODES): far over MAX_ROUTES. */
const TALLEST_LADDER = Math.floor((MAX_NODES - 1) / 2);

/** An id one character too long. */
const LONG_ID = "x".repeat(MAX_ID_LENGTH + 1);
const ID_MESSAGE = `must be at most ${MAX_ID_LENGTH} characters`;

describe("the caps", () => {
  // Every node counts at least one route (countRoutes), so a lower route cap
  // would make the node cap unreachable.
  it("allow at least one route per node: MAX_ROUTES >= MAX_NODES", () => {
    expect(MAX_ROUTES).toBeGreaterThanOrEqual(MAX_NODES);
  });

  it("leave room for the ladder tests: a ladder within MAX_NODES can break MAX_ROUTES", () => {
    expect(2 ** (TALLEST_LADDER + 1) - 1).toBeGreaterThan(MAX_ROUTES);
    expect(LARGEST_LADDER).toBeLessThan(TALLEST_LADDER);
  });
});

describe("countRoutes", () => {
  // Not end-to-end routes: the partial route to each node counts too.
  it("counts one route per node in a chain", () => {
    expect(countRoutes(["lb", "app", "db"], [{ from: "lb", to: "app" }, { from: "app", to: "db" }], "lb")).toBe(3);
  });

  it("doubles the routes with every diamond in a ladder", () => {
    for (const k of [1, 2, 7, 22]) {
      const { nodes, edges } = ladder(k);
      expect(countRoutes(nodes.map((n) => n.id), edges, "lb")).toBe(2 ** (k + 1) - 1);
    }
  });

  it("gives a node that no route reaches a route of its own, carried downstream", () => {
    // lb alone; orphan -> db: orphan has its own route, db gets it.
    expect(countRoutes(["lb", "orphan", "db"], [{ from: "orphan", to: "db" }], "lb")).toBe(3);
  });

  it("counts each attempt a route can carry: 1 + the retries on its edges", () => {
    // lb -> app (1 route), app -> db with 2 retries: db's route comes in 3 variants.
    const edges = [{ from: "lb", to: "app" }, { from: "app", to: "db", retries: 2 }];
    expect(countRoutes(["lb", "app", "db"], edges, "lb")).toBe(1 + 1 + 3);
    // Retries add up along a route: + db -> store with 5 retries gives 1 + 2 + 5 variants at store.
    const longer = [...edges, { from: "db", to: "store", retries: 5 }];
    expect(countRoutes(["lb", "app", "db", "store"], longer, "lb")).toBe(1 + 1 + 3 + 8);
  });

  // A negative count used to cancel out routes elsewhere, so a revived state
  // with retries: -1e15 on one edge let any graph through.
  it("counts negative retries as 0, so they cannot hide routes", () => {
    const { nodes, edges } = ladder(TALLEST_LADDER);
    const ids = nodes.map((n) => n.id);
    const plain = countRoutes(ids, edges, "lb");
    const negative = edges.map((edge, i) => (i === 0 ? { ...edge, retries: -1e15 } : edge));
    expect(countRoutes(ids, negative, "lb")).toBe(plain);
    expect(countRoutes(ids, edges.map((edge) => ({ ...edge, retries: -Infinity })), "lb")).toBe(plain);
  });

  it("gives NaN for NaN retries and Infinity for infinite ones: both over the limit", () => {
    const edges = [{ from: "lb", to: "app", retries: NaN }];
    expect(countRoutes(["lb", "app"], edges, "lb")).toBeNaN();
    expect(countRoutes(["lb", "app"], [{ from: "lb", to: "app", retries: Infinity }], "lb")).toBe(Infinity);
  });

  it("leaves out nodes on a cycle and ignores edges to unknown nodes", () => {
    const edges = [{ from: "lb", to: "a" }, { from: "a", to: "b" }, { from: "b", to: "a" }, { from: "lb", to: "ghost" }];
    expect(countRoutes(["lb", "a", "b"], edges, "lb")).toBe(1);
  });

  it("is linear: a 20,000-node chain does not overflow the stack", () => {
    const ids = Array.from({ length: 20_000 }, (_, i) => `n${i}`);
    const edges = ids.slice(1).map((to, i) => ({ from: `n${i}`, to }));
    expect(countRoutes(ids, edges, "n0")).toBe(20_000);
  });
});

describe("loadScenario: array caps", () => {
  const node = (id: string) => ({ id, type: "appServer", config: {} });
  const setHealth = { op: "setHealth", node: "lb", health: "up" };

  it.each([
    [
      "architecture.nodes",
      () => scenario({ nodes: [{ id: "lb", type: "loadBalancer", config: {} }, ...Array.from({ length: MAX_NODES }, (_, i) => node(`n${i}`))], edges: [] }),
      `at most ${MAX_NODES} nodes`,
    ],
    [
      "architecture.edges",
      () => {
        // A complete DAG on 24 nodes has 276 edges: more than MAX_EDGES, and no duplicates.
        const ids = ["lb", ...Array.from({ length: 23 }, (_, i) => `n${i}`)];
        const edges: Edge[] = [];
        ids.forEach((from, i) => ids.slice(i + 1).forEach((to) => edges.push({ from, to })));
        return scenario({ nodes: ids.map((id) => (id === "lb" ? { id, type: "loadBalancer", config: {} } : node(id))), edges });
      },
      `at most ${MAX_EDGES} edges`,
    ],
    [
      "incidents",
      () => ({
        ...scenario(ladder(1)),
        incidents: Array.from({ length: MAX_INCIDENTS + 1 }, () => ({ atTick: 1, label: "x", operations: [] })),
      }),
      `at most ${MAX_INCIDENTS} incidents`,
    ],
    [
      "incidents[0].operations",
      () => ({
        ...scenario(ladder(1)),
        incidents: [{ atTick: 1, label: "x", operations: Array.from({ length: MAX_OPERATIONS_PER_INCIDENT + 1 }, () => setHealth) }],
      }),
      `at most ${MAX_OPERATIONS_PER_INCIDENT} operations`,
    ],
    [
      "availableChoices",
      () => ({ ...scenario(ladder(1)), availableChoices: Array.from({ length: MAX_AVAILABLE_CHOICES + 1 }, () => "addCache") }),
      `at most ${MAX_AVAILABLE_CHOICES} choices`,
    ],
    [
      "incidents[0].operations[0].edges",
      () => ({
        ...scenario(ladder(1)),
        incidents: [
          {
            atTick: 1,
            label: "x",
            operations: [{ op: "addNode", node: node("new"), edges: Array.from({ length: MAX_ADD_NODE_EDGES + 1 }, () => ({ from: "lb", to: "new" })) }],
          },
        ],
      }),
      `at most ${MAX_ADD_NODE_EDGES} edges`,
    ],
  ])("rejects %s over its cap", (path, make, message) => {
    expect(errorsOf(loadScenario(make()))).toContain(`${path}: ${message}`);
  });

  it("accepts incidents, operations and choices at their caps", () => {
    const input = {
      ...scenario(ladder(1)),
      incidents: Array.from({ length: MAX_INCIDENTS }, (_, i) => ({
        atTick: 1,
        label: `x${i}`,
        operations: i === 0 ? Array.from({ length: MAX_OPERATIONS_PER_INCIDENT }, () => setHealth) : [],
      })),
      availableChoices: Array.from({ length: MAX_AVAILABLE_CHOICES }, () => "addCache"),
    };
    expect(loadScenario(input).ok).toBe(true);
  });

  // Without the cap checked first, zod makes one issue per hole and the
  // process runs out of memory (or at least blows the 1 s timeout).
  it("rejects a sparse architecture.nodes of length 1e7 quickly, with one error", { timeout: 1000 }, () => {
    const input = scenario({ nodes: new Array(1e7), edges: [] });
    expect(errorsOf(loadScenario(input))).toEqual([`architecture.nodes: at most ${MAX_NODES} nodes`]);
  });

  it("rejects a sparse incidents array of length 1e7 quickly, with one error", { timeout: 1000 }, () => {
    const input = { ...scenario(ladder(1)), incidents: new Array(1e7) };
    expect(errorsOf(loadScenario(input))).toEqual([`incidents: at most ${MAX_INCIDENTS} incidents`]);
  });
});

describe("loadScenario: duration cap", () => {
  const withDuration = (durationTicks: number) => ({ ...scenario(ladder(1)), timeline: { durationTicks } });

  it("loads a run of MAX_DURATION_TICKS ticks", () => {
    expect(loadScenario(withDuration(MAX_DURATION_TICKS)).ok).toBe(true);
  });

  it("rejects one tick more", () => {
    expect(errorsOf(loadScenario(withDuration(MAX_DURATION_TICKS + 1)))).toEqual([
      `timeline.durationTicks: at most ${MAX_DURATION_TICKS} ticks`,
    ]);
  });

  it("rejects a run of 1e7 ticks", () => {
    expect(errorsOf(loadScenario(withDuration(1e7)))).toEqual([`timeline.durationTicks: at most ${MAX_DURATION_TICKS} ticks`]);
  });

  it("bounds incidents and spikes by the timeline, so by the cap too", () => {
    const lastTick = MAX_DURATION_TICKS - 1;
    const atCap = {
      ...withDuration(MAX_DURATION_TICKS),
      load: { users: { pattern: "spike", base: 100, peak: 200, atTick: lastTick, durationTicks: 1 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
      incidents: [{ atTick: lastTick, label: "x", operations: [] }],
    };
    expect(loadScenario(atCap).ok).toBe(true);

    const past = {
      ...atCap,
      load: { ...atCap.load, users: { ...atCap.load.users, atTick: MAX_DURATION_TICKS } },
      incidents: [{ atTick: MAX_DURATION_TICKS, label: "x", operations: [] }],
    };
    const errors = errorsOf(loadScenario(past));
    expect(errors).toHaveLength(2);
    expect(errors.some((e) => e.startsWith("load.users.durationTicks: the spike"))).toBe(true);
    expect(errors.some((e) => e.startsWith("incidents[0].atTick: tick 3600 is outside the timeline"))).toBe(true);
  });
});

describe("loadScenario: route cap", () => {
  it("loads the largest ladder within the cap", () => {
    expect(2 ** (LARGEST_LADDER + 1) - 1).toBeLessThanOrEqual(MAX_ROUTES);
    expect(loadScenario(scenario(ladder(LARGEST_LADDER))).ok).toBe(true);
  });

  it("rejects one layer more", () => {
    expect(errorsOf(loadScenario(scenario(ladder(LARGEST_LADDER + 1))))).toEqual([`architecture.edges: ${ROUTE_MESSAGE}`]);
  });

  // Within the node and edge caps, but exponentially many routes. Before the
  // route cap, the k = 22 ladder (45 nodes, 2^23 - 1 routes) ran the heap out
  // of memory on the first step.
  it("rejects the tallest ladder within MAX_NODES with the route message", () => {
    expect(errorsOf(loadScenario(scenario(ladder(TALLEST_LADDER))))).toEqual([`architecture.edges: ${ROUTE_MESSAGE}`]);
  });

  it("counts retried variants: retries can push a graph within the plain route cap over it", () => {
    const { nodes, edges } = ladder(LARGEST_LADDER);
    const withRetries = edges.map((edge) => ({ ...edge, retries: 5 }));
    expect(errorsOf(loadScenario(scenario({ nodes, edges: withRetries })))).toEqual([`architecture.edges: ${ROUTE_MESSAGE}`]);
  });

  it("rejects an incident whose addNode would exceed the cap, at that operation", () => {
    const k = LARGEST_LADDER;
    const input = {
      ...scenario(ladder(k)),
      incidents: [
        { atTick: 1, label: "harmless", operations: [{ op: "setHealth", node: "lb", health: "up" }] },
        {
          atTick: 2,
          label: "one more layer",
          operations: [
            {
              op: "addNode",
              node: { id: "end", type: "appServer", config: {} },
              edges: [{ from: `a${k}`, to: "end" }, { from: `b${k}`, to: "end" }],
            },
          ],
        },
      ],
    };
    expect(incidentErrorsOf(input)).toEqual([`incidents[1].operations[0]: ${ROUTE_MESSAGE}`]);
  });

  it("rejects incidents that grow the graph past MAX_NODES, from the first node too many", () => {
    const addNode = (i: number) => ({ op: "addNode", node: { id: `x${i}`, type: "appServer", config: {} }, edges: [] });
    const input = {
      ...scenario(ladder(1)),
      // 3 nodes to start with, then up to 2 × MAX_OPERATIONS_PER_INCIDENT more,
      // each adding one route of its own (well within MAX_ROUTES).
      incidents: [0, 1].map((n) => ({
        atTick: 1,
        label: `grow ${n}`,
        operations: Array.from({ length: MAX_OPERATIONS_PER_INCIDENT }, (_, j) => addNode(n * MAX_OPERATIONS_PER_INCIDENT + j)),
      })),
    };
    const at = MAX_NODES - 3; // index of the addNode that makes MAX_NODES + 1
    expect(at).toBeLessThan(2 * MAX_OPERATIONS_PER_INCIDENT);
    const incident = Math.floor(at / MAX_OPERATIONS_PER_INCIDENT);
    const operation = at % MAX_OPERATIONS_PER_INCIDENT;
    expect(incidentErrorsOf(input)[0]).toBe(
      `incidents[${incident}].operations[${operation}]: the graph would have more than ${MAX_NODES} nodes`,
    );
  });
});

describe("loadScenario: id length", () => {
  const ok = "x".repeat(MAX_ID_LENGTH);
  /** Ladder(1) (lb, a1, b1) with one incident at tick 1 made of `operation`. */
  const withOperation = (operation: unknown) => ({
    ...scenario(ladder(1)),
    incidents: [{ atTick: 1, label: "x", operations: [operation] }],
  });
  const appServer = (id: string) => ({ id, type: "appServer", config: {} });

  it.each([
    ["architecture.nodes[1].id", () => scenario({ nodes: [{ id: "lb", type: "loadBalancer", config: {} }, appServer(LONG_ID)], edges: [] })],
    ["architecture.nodes[1].type", () => scenario({ nodes: [{ id: "lb", type: "loadBalancer", config: {} }, { id: "a", type: LONG_ID, config: {} }], edges: [] })],
    ["architecture.edges[0].from", () => scenario({ ...ladder(1), edges: [{ from: LONG_ID, to: "a1" }] })],
    ["architecture.edges[0].to", () => scenario({ ...ladder(1), edges: [{ from: "lb", to: LONG_ID }] })],
    ["architecture.entry", () => ({ ...scenario(ladder(1)), architecture: { ...ladder(1), entry: LONG_ID } })],
    ["availableChoices[0]", () => ({ ...scenario(ladder(1)), availableChoices: [LONG_ID] })],
    ["incidents[0].operations[0].node", () => withOperation({ op: "setConfig", node: LONG_ID, patch: {} })],
    ["incidents[0].operations[0].node", () => withOperation({ op: "setHealth", node: LONG_ID, health: "up" })],
    ["incidents[0].operations[0].node", () => withOperation({ op: "removeNode", node: LONG_ID })],
    ["incidents[0].operations[0].from", () => withOperation({ op: "removeEdge", from: LONG_ID, to: "a1" })],
    ["incidents[0].operations[0].to", () => withOperation({ op: "removeEdge", from: "lb", to: LONG_ID })],
    ["incidents[0].operations[0].from", () => withOperation({ op: "insertNode", node: appServer("mid"), from: LONG_ID, to: "a1" })],
    ["incidents[0].operations[0].to", () => withOperation({ op: "insertNode", node: appServer("mid"), from: "lb", to: LONG_ID })],
    ["incidents[0].operations[0].node.id", () => withOperation({ op: "insertNode", node: appServer(LONG_ID), from: "lb", to: "a1" })],
    ["incidents[0].operations[0].node.id", () => withOperation({ op: "addNode", node: appServer(LONG_ID), edges: [] })],
    ["incidents[0].operations[0].edges[0].from", () => withOperation({ op: "addNode", node: appServer("new"), edges: [{ from: LONG_ID, to: "new" }] })],
  ])("rejects a %s longer than MAX_ID_LENGTH", (path, make) => {
    expect(errorsOf(loadScenario(make()))).toContain(`${path}: ${ID_MESSAGE}`);
  });

  it("accepts ids of exactly MAX_ID_LENGTH characters", () => {
    const input = {
      ...scenario({ nodes: [{ id: ok, type: "loadBalancer", config: {} }, appServer("a")], edges: [{ from: ok, to: "a" }] }),
      incidents: [{ atTick: 1, label: "x", operations: [{ op: "setHealth", node: ok, health: "up" }] }],
    };
    input.architecture.entry = ok;
    expect(loadScenario(input).ok).toBe(true);
  });
});

// Without these caps, users: 1e308 made the offered rate Infinity, which
// came out as null in JSON while every other metric read 0: a run that
// looked healthy. simulation/limits.test.ts checks the rate at the caps.
describe("loadScenario: load caps", () => {
  const withLoad = (load: Record<string, unknown>) => ({ ...scenario(ladder(1)), load: { ...scenario(ladder(1)).load, ...load } });
  const usersMessage = `at most ${MAX_USERS} users`;

  it.each([
    ["users", { pattern: "steady", users: MAX_USERS * 10 }],
    ["base", { pattern: "dailyPeak", base: 1e308, peak: 1e308, periodTicks: 5 }],
    ["peak", { pattern: "spike", base: 0, peak: MAX_USERS + 1, atTick: 1, durationTicks: 2 }],
    ["to", { pattern: "growth", from: 0, to: 1e308 }],
  ])("rejects a %s above MAX_USERS", (field, users) => {
    expect(errorsOf(loadScenario(withLoad({ users })))).toContain(`load.users.${field}: ${usersMessage}`);
  });

  it("rejects more than MAX_REQUESTS_PER_USER_PER_SECOND requests per user per second", () => {
    expect(errorsOf(loadScenario(withLoad({ requestsPerUserPerSecond: MAX_REQUESTS_PER_USER_PER_SECOND + 1 })))).toEqual([
      `load.requestsPerUserPerSecond: at most ${MAX_REQUESTS_PER_USER_PER_SECOND} requests per user per second`,
    ]);
  });

  it("accepts every load number at its cap", () => {
    for (const users of [
      { pattern: "steady", users: MAX_USERS },
      { pattern: "dailyPeak", base: MAX_USERS, peak: MAX_USERS, periodTicks: 5 },
      { pattern: "spike", base: MAX_USERS, peak: MAX_USERS, atTick: 1, durationTicks: 2 },
      { pattern: "growth", from: MAX_USERS, to: MAX_USERS },
    ]) {
      expect(loadScenario(withLoad({ users, requestsPerUserPerSecond: MAX_REQUESTS_PER_USER_PER_SECOND })).ok).toBe(true);
    }
  });
});
