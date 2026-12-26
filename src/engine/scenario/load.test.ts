import { describe, expect, it } from "vitest";

import { formatScenarioError } from "./errors.ts";
import { MAX_EDGES, MAX_NODES } from "./limits.ts";
import { loadScenario, type LoadScenarioResult } from "./load.ts";

/** A full, valid scenario: an online shop with LB -> app -> db. A fresh copy on every call. */
function onlineShop() {
  return {
    formatVersion: 1,
    id: "growing-pains",
    title: "Growing pains",
    summary: "Your shop grows from 1,000 to 20,000 users. Something will give.",
    app: {
      name: "Online shop",
      requestClasses: { read: "Browse products", write: "Place order" },
    },
    timeline: { durationTicks: 600, compressedTime: "about 6 months" },
    architecture: {
      nodes: [
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: { servers: 2, serviceTimeMs: { read: 20, write: 40 }, timeoutMs: 2000 } },
        { id: "db", type: "database", config: { cores: 4, serviceTimeMs: { read: 8, write: 15 } } },
      ],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db" },
      ],
      entry: "lb",
    },
    load: {
      users: { pattern: "growth", from: 1000, to: 20000 },
      requestsPerUserPerSecond: 0.05,
      readRatio: 0.9,
    },
    incidents: [
      {
        atTick: 300,
        label: "Database slows down",
        operations: [{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }],
      },
    ] as Array<{ atTick: number; label: string; operations: unknown[] }>,
    availableChoices: ["addAppServer", "addDatabaseIndex", "addCache", "upgradeDatabase"],
  };
}

/** The errors from a failed load, as one-line strings. Fails the test if loading succeeded. */
function errorsOf(result: LoadScenarioResult): string[] {
  if (result.ok) throw new Error("expected the scenario to be rejected");
  return result.errors.map(formatScenarioError);
}

describe("loadScenario: valid scenarios", () => {
  it("accepts the online shop example", () => {
    const input = onlineShop();
    const result = loadScenario(input);
    expect(result).toEqual({ ok: true, scenario: input });
  });

  it("accepts a second app with its own request-class labels, with no engine changes", () => {
    const booking = {
      formatVersion: 1,
      id: "monday-morning-rush",
      title: "Monday morning rush",
      summary: "Everyone books their GP appointment at 8am on Monday.",
      app: {
        name: "Patient booking",
        requestClasses: { read: "Check free slots", write: "Book appointment" },
      },
      timeline: { durationTicks: 120 },
      architecture: {
        nodes: [
          { id: "lb", type: "loadBalancer", config: {} },
          { id: "api", type: "appServer", config: { servers: 1 } },
          { id: "cache", type: "cache", config: { hitRate: 0.8 } },
          { id: "db", type: "database", config: { cores: 2 } },
        ],
        edges: [
          { from: "lb", to: "api" },
          { from: "api", to: "cache" },
          { from: "cache", to: "db" },
        ],
        entry: "lb",
      },
      load: {
        users: { pattern: "spike", base: 200, peak: 5000, atTick: 10, durationTicks: 30 },
        requestsPerUserPerSecond: 0.2,
        readRatio: 0.7,
      },
      incidents: [
        { atTick: 40, label: "Cache node crashes", operations: [{ op: "setHealth", node: "cache", health: "down" }] },
      ],
      availableChoices: ["addAppServer"],
    };

    const result = loadScenario(booking);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.scenario.app.requestClasses).toEqual({ read: "Check free slots", write: "Book appointment" });
    }
  });

  it.each([
    { pattern: "steady", users: 500 },
    { pattern: "dailyPeak", base: 100, peak: 900, periodTicks: 24 },
    { pattern: "spike", base: 100, peak: 900, atTick: 5, durationTicks: 10 },
    { pattern: "growth", from: 10, to: 100 },
  ])("accepts the $pattern load pattern", (users) => {
    const input = onlineShop();
    expect(loadScenario({ ...input, load: { ...input.load, users } }).ok).toBe(true);
  });

  it("accepts every operation type in incidents", () => {
    const input = onlineShop();
    input.incidents = [
      { atTick: 1, label: "Tune app", operations: [{ op: "setConfig", node: "app", patch: { servers: 4 } }] },
      {
        atTick: 2,
        label: "Add cache",
        operations: [
          {
            op: "addNode",
            node: { id: "cache", type: "cache", config: {} },
            edges: [
              { from: "app", to: "cache" },
              { from: "cache", to: "db" },
            ],
          },
        ],
      },
      { atTick: 3, label: "Cache fails", operations: [{ op: "setHealth", node: "cache", health: "down" }] },
      { atTick: 4, label: "Drop cache", operations: [{ op: "removeNode", node: "cache" }] },
      { atTick: 5, label: "Cut app off", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
      {
        atTick: 6,
        label: "Proxy in front of the app",
        operations: [{ op: "insertNode", node: { id: "proxy", type: "loadBalancer", config: {} }, from: "lb", to: "app" }],
      },
    ];
    expect(loadScenario(input)).toEqual({ ok: true, scenario: input });
  });

  it("accepts inserting a cache by removing app -> db and adding the cache with both edges", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Insert cache",
        operations: [
          { op: "removeEdge", from: "app", to: "db" },
          {
            op: "addNode",
            node: { id: "cache", type: "cache", config: {} },
            edges: [
              { from: "app", to: "cache" },
              { from: "cache", to: "db" },
            ],
          },
        ],
      },
    ];
    expect(loadScenario(input).ok).toBe(true);
  });
});

describe("loadScenario: shape errors", () => {
  it("reports a field with the wrong type, with its path", () => {
    const input = onlineShop();
    const result = loadScenario({ ...input, load: { ...input.load, readRatio: 1.5 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["load.readRatio"]);
  });

  it("rejects an id that is not a slug", () => {
    const result = loadScenario({ ...onlineShop(), id: "Growing Pains" });
    expect(errorsOf(result)).toEqual(['id: must be a slug such as "growing-pains"']);
  });

  it("rejects a non-integer duration", () => {
    const input = onlineShop();
    const result = loadScenario({ ...input, timeline: { durationTicks: 10.5 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["timeline.durationTicks"]);
  });

  it("rejects an unknown load pattern", () => {
    const input = onlineShop();
    const result = loadScenario({ ...input, load: { ...input.load, users: { pattern: "random" } } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["load.users.pattern"]);
  });

  it("accepts edge retries from 0 to 5 and leaves a missing value missing", () => {
    for (const retries of [0, 2, 5]) {
      const input = onlineShop();
      const edges = [{ from: "lb", to: "app" }, { from: "app", to: "db", retries }];
      const withRetries = { ...input, architecture: { ...input.architecture, edges } };
      expect(loadScenario(withRetries)).toEqual({ ok: true, scenario: withRetries });
    }
  });

  it.each([6, -1, 1.5, "2"])("rejects edge retries of %j", (retries) => {
    const input = onlineShop();
    const edges = [{ from: "lb", to: "app" }, { from: "app", to: "db", retries }];
    const result = loadScenario({ ...input, architecture: { ...input.architecture, edges } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["architecture.edges[1].retries"]);
  });

  it("rejects an unknown edge field", () => {
    const input = onlineShop();
    const edges = [{ from: "lb", to: "app", retry: 2 }, { from: "app", to: "db" }];
    const result = loadScenario({ ...input, architecture: { ...input.architecture, edges } });
    expect(errorsOf(result)).toEqual(["architecture.edges[0].retry: unknown field"]);
  });

  it("rejects an unknown operation", () => {
    const input = onlineShop();
    input.incidents = [{ atTick: 1, label: "Boom", operations: [{ op: "explode", node: "db" }] }];
    const result = loadScenario(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["incidents[0].operations[0].op"]);
  });
});

describe("loadScenario: graph checks", () => {
  it("rejects duplicate node ids", () => {
    const input = onlineShop();
    input.architecture.nodes.push({ id: "app", type: "appServer", config: {} });
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.nodes[3].id: duplicate node id "app"']);
  });

  it("rejects an edge to an unknown node", () => {
    const input = onlineShop();
    input.architecture.edges[1]!.to = "dbx";
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.edges[1].to: unknown node "dbx"']);
  });

  it("rejects an edge from an unknown node", () => {
    const input = onlineShop();
    input.architecture.edges[0]!.from = "lbx";
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.edges[0].from: unknown node "lbx"']);
  });

  it("rejects a cycle", () => {
    const input = onlineShop();
    input.architecture.nodes.push({ id: "cache", type: "cache", config: {} });
    input.architecture.edges.push({ from: "db", to: "cache" }, { from: "cache", to: "app" });
    expect(errorsOf(loadScenario(input))).toEqual([
      'architecture.edges: the edges form a cycle involving nodes "app", "db", "cache"',
    ]);
  });

  it("rejects an edge from a node to itself", () => {
    const input = onlineShop();
    input.architecture.edges.splice(1, 1, { from: "app", to: "app" });
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.edges: the edges form a cycle involving nodes "app"']);
  });

  it("loads a chain of MAX_NODES nodes, and finds a cycle at the far end of it", () => {
    const input = onlineShop();
    const ids = Array.from({ length: MAX_NODES }, (_, i) => `n${i}`);
    input.architecture.nodes = ids.map((id) => ({ id, type: "appServer", config: {} }));
    input.architecture.edges = ids.slice(1).map((id, i) => ({ from: `n${i}`, to: id }));
    input.architecture.entry = "n0";
    input.incidents = [];
    expect(loadScenario(input).ok).toBe(true);

    const last = `n${MAX_NODES - 1}`;
    const beforeLast = `n${MAX_NODES - 2}`;
    input.architecture.edges.push({ from: last, to: beforeLast });
    expect(errorsOf(loadScenario(input))).toEqual([
      `architecture.edges: the edges form a cycle involving nodes "${beforeLast}", "${last}"`,
    ]);
  });

  // A chain this long used to run the heap out of memory on the first step.
  it("rejects a chain of 20,000 nodes at the node cap, with one error", () => {
    const input = onlineShop();
    const ids = Array.from({ length: 20_000 }, (_, i) => `n${i}`);
    input.architecture.nodes = ids.map((id) => ({ id, type: "appServer", config: {} }));
    input.architecture.edges = ids.slice(1).map((id, i) => ({ from: `n${i}`, to: id }));
    input.architecture.entry = "n0";
    input.incidents = [];
    const errors = errorsOf(loadScenario(input));
    expect(errors).toContain(`architecture.nodes: at most ${MAX_NODES} nodes`);
    expect(errors).toContain(`architecture.edges: at most ${MAX_EDGES} edges`);
    expect(errors).toHaveLength(2);
  });

  it("rejects an empty architecture", () => {
    const input = onlineShop();
    input.architecture.nodes = [];
    input.architecture.edges = [];
    input.incidents = [];
    expect(errorsOf(loadScenario(input))).toEqual([
      "architecture.nodes: must have at least one node",
      'architecture.entry: unknown node "lb"',
    ]);
  });

  it("rejects a missing entry", () => {
    const input: { architecture: Record<string, unknown> } = onlineShop();
    delete input.architecture["entry"];
    expect(errorsOf(loadScenario(input))).toEqual([
      "architecture.entry: Invalid input: expected string, received undefined",
    ]);
  });

  it("rejects an entry that is not a node", () => {
    const input = onlineShop();
    input.architecture.entry = "gateway";
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.entry: unknown node "gateway"']);
  });

  it("rejects an edge into the entry node", () => {
    const input = onlineShop();
    input.architecture.entry = "app";
    expect(errorsOf(loadScenario(input))).toEqual([
      'architecture.edges[0].to: the entry node "app" may not have incoming edges',
    ]);
  });

  it("accepts a diamond, which has no cycle", () => {
    const input = onlineShop();
    input.architecture.nodes.push({ id: "cache", type: "cache", config: {} });
    input.architecture.edges.push({ from: "app", to: "cache" }, { from: "cache", to: "db" });
    expect(loadScenario(input).ok).toBe(true);
  });

  it("rejects an incident at or after the end of the timeline", () => {
    const input = onlineShop();
    input.incidents[0]!.atTick = 600;
    expect(errorsOf(loadScenario(input))).toEqual(["incidents[0].atTick: tick 600 is outside the timeline (0 to 599)"]);
  });

  it.each([
    [{ op: "setConfig", node: "dbx", patch: {} }],
    [{ op: "setHealth", node: "dbx", health: "down" }],
    [{ op: "removeNode", node: "dbx" }],
  ])("rejects an operation on an unknown node: %j", (operation) => {
    const input = onlineShop();
    input.incidents = [{ atTick: 1, label: "Oops", operations: [{ op: "setHealth", node: "db", health: "up" }, operation] }];
    expect(errorsOf(loadScenario(input))).toEqual(['incidents[0].operations[1].node: unknown node "dbx"']);
  });

  it("rejects addNode edges to unknown nodes and duplicate ids", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Add things",
        operations: [
          { op: "addNode", node: { id: "db", type: "database", config: {} }, edges: [] },
          { op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "cache", to: "dbx" }] },
        ],
      },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0].node.id: duplicate node id "db"',
      'incidents[0].operations[1].edges[0].to: unknown node "dbx"',
    ]);
  });

  it("checks incident operations in time order, not file order", () => {
    const input = onlineShop();
    input.incidents = [
      // Listed first, but happens after the cache is added at tick 5.
      { atTick: 10, label: "Cache fails", operations: [{ op: "setHealth", node: "cache", health: "down" }] },
      {
        atTick: 5,
        label: "Add cache",
        operations: [{ op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "app", to: "cache" }] }],
      },
    ];
    expect(loadScenario(input).ok).toBe(true);

    // Referring to the cache before it is added is an error.
    input.incidents[0]!.atTick = 1;
    expect(errorsOf(loadScenario(input))).toEqual(['incidents[0].operations[0].node: unknown node "cache"']);
  });

  it("rejects an operation on a node removed by an earlier incident", () => {
    const input = onlineShop();
    input.incidents = [
      { atTick: 1, label: "Remove db", operations: [{ op: "removeNode", node: "db" }] },
      { atTick: 2, label: "Db fails", operations: [{ op: "setHealth", node: "db", health: "down" }] },
    ];
    expect(errorsOf(loadScenario(input))).toEqual(['incidents[1].operations[0].node: unknown node "db"']);
  });

  it("rejects removing the entry node", () => {
    const input = onlineShop();
    input.incidents = [{ atTick: 1, label: "LB gone", operations: [{ op: "removeNode", node: "lb" }] }];
    expect(errorsOf(loadScenario(input))).toEqual(['incidents[0].operations[0].node: cannot remove the entry node "lb"']);
  });

  it("rejects an addNode edge that does not touch the new node", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Add cache",
        operations: [
          {
            op: "addNode",
            node: { id: "cache", type: "cache", config: {} },
            edges: [
              { from: "app", to: "cache" },
              { from: "lb", to: "db" },
            ],
          },
        ],
      },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0].edges[1]: edge must start or end at the new node "cache"',
    ]);
  });

  it("rejects an addNode edge into the entry node", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Add gateway",
        operations: [{ op: "addNode", node: { id: "gw", type: "loadBalancer", config: {} }, edges: [{ from: "gw", to: "lb" }] }],
      },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0].edges[0].to: the entry node "lb" may not have incoming edges',
    ]);
  });

  it("rejects an addNode that creates a cycle", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Add cache",
        operations: [
          {
            op: "addNode",
            node: { id: "cache", type: "cache", config: {} },
            edges: [
              { from: "db", to: "cache" },
              { from: "cache", to: "app" },
            ],
          },
        ],
      },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0].edges: the edges form a cycle involving nodes "app", "db", "cache"',
    ]);
  });

  it("forgets the edges of a removed node when checking later addNode operations for cycles", () => {
    const input = onlineShop();
    input.incidents = [
      { atTick: 1, label: "Drop db", operations: [{ op: "removeNode", node: "db" }] },
      {
        atTick: 2,
        label: "New db that calls back into the old app path",
        // Would form app -> db -> app if the edge app -> db were still there.
        operations: [{ op: "addNode", node: { id: "db", type: "database", config: {} }, edges: [{ from: "db", to: "app" }] }],
      },
    ];
    expect(loadScenario(input).ok).toBe(true);
  });

  it("reports a cycle in the starting architecture only once, not again at each addNode", () => {
    const input = onlineShop();
    input.architecture.edges.push({ from: "db", to: "app" });
    input.incidents = [
      {
        atTick: 1,
        label: "Add cache",
        operations: [{ op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "app", to: "cache" }] }],
      },
    ];
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.edges: the edges form a cycle involving nodes "app", "db"']);
  });

  it("rejects removing an edge that does not exist", () => {
    const input = onlineShop();
    input.incidents = [{ atTick: 1, label: "Cut", operations: [{ op: "removeEdge", from: "lb", to: "db" }] }];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0]: there is no edge from "lb" to "db" at this point',
    ]);
  });

  it("rejects removing an edge to an unknown node, reporting only the unknown node", () => {
    const input = onlineShop();
    input.incidents = [{ atTick: 1, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "dbx" }] }];
    expect(errorsOf(loadScenario(input))).toEqual(['incidents[0].operations[0].to: unknown node "dbx"']);
  });

  it("rejects removing the same edge twice, tracking edges in time order", () => {
    const input = onlineShop();
    input.incidents = [
      { atTick: 5, label: "Cut again", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
      { atTick: 2, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0]: there is no edge from "app" to "db" at this point',
    ]);
  });

  it("rejects removing an edge of a node removed earlier", () => {
    const input = onlineShop();
    input.incidents = [
      { atTick: 1, label: "Drop db", operations: [{ op: "removeNode", node: "db" }] },
      { atTick: 2, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
    ];
    expect(errorsOf(loadScenario(input))).toEqual(['incidents[1].operations[0].to: unknown node "db"']);
  });

  it("allows removing an edge added by an earlier addNode", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Add cache",
        operations: [{ op: "addNode", node: { id: "cache", type: "cache", config: {} }, edges: [{ from: "app", to: "cache" }] }],
      },
      { atTick: 2, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "cache" }] },
    ];
    expect(loadScenario(input).ok).toBe(true);
  });

  it("forgets a removed edge when checking later addNode operations for cycles", () => {
    const input = onlineShop();
    input.incidents = [
      { atTick: 1, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
      {
        atTick: 2,
        label: "Reverse",
        // db -> x -> app would close a cycle if app -> db were still there.
        operations: [
          {
            op: "addNode",
            node: { id: "x", type: "loadBalancer", config: {} },
            edges: [
              { from: "db", to: "x" },
              { from: "x", to: "app" },
            ],
          },
        ],
      },
    ];
    expect(loadScenario(input).ok).toBe(true);
  });

  it("rejects the same edge twice in the architecture, at the second one", () => {
    const input = onlineShop();
    input.architecture.edges.push({ from: "app", to: "db" });
    expect(errorsOf(loadScenario(input))).toEqual(['architecture.edges[2]: duplicate edge from "app" to "db"']);
  });

  it("rejects the same edge twice in one addNode", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Add cache",
        operations: [
          {
            op: "addNode",
            node: { id: "cache", type: "cache", config: {} },
            edges: [
              { from: "app", to: "cache" },
              { from: "app", to: "cache" },
            ],
          },
        ],
      },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0].edges[1]: duplicate edge from "app" to "cache"',
    ]);
  });

  it("insertNode replaces the edge, so later operations see from -> node -> to", () => {
    const input = onlineShop();
    input.incidents = [
      {
        atTick: 1,
        label: "Insert cache",
        operations: [{ op: "insertNode", node: { id: "cache", type: "cache", config: {} }, from: "app", to: "db" }],
      },
      { atTick: 2, label: "Cut", operations: [{ op: "removeEdge", from: "cache", to: "db" }] },
      { atTick: 3, label: "Cut again", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[2].operations[0]: there is no edge from "app" to "db" at this point',
    ]);
  });

  it("rejects an insertNode on a missing edge, with an unknown end, or with a used id", () => {
    const input = onlineShop();
    const cache = { id: "cache", type: "cache", config: {} };
    input.incidents = [
      { atTick: 1, label: "No edge", operations: [{ op: "insertNode", node: cache, from: "lb", to: "db" }] },
      { atTick: 2, label: "Unknown", operations: [{ op: "insertNode", node: { ...cache, id: "c2" }, from: "app", to: "dbx" }] },
      { atTick: 3, label: "Used id", operations: [{ op: "insertNode", node: { ...cache, id: "db" }, from: "app", to: "db" }] },
    ];
    expect(errorsOf(loadScenario(input))).toEqual([
      'incidents[0].operations[0]: there is no edge from "lb" to "db" at this point',
      'incidents[1].operations[0].to: unknown node "dbx"',
      'incidents[2].operations[0].node.id: duplicate node id "db"',
      'incidents[2].operations[0]: the edges form a cycle involving nodes "db"',
    ]);
  });

  it("reports several graph problems at once", () => {
    const input = onlineShop();
    input.architecture.edges[1]!.to = "dbx";
    input.incidents[0]!.atTick = 700;
    expect(errorsOf(loadScenario(input))).toEqual([
      'architecture.edges[1].to: unknown node "dbx"',
      "incidents[0].atTick: tick 700 is outside the timeline (0 to 599)",
    ]);
  });
});

describe("loadScenario: load patterns", () => {
  function withUsers(users: Record<string, unknown>) {
    const input = onlineShop();
    return { ...input, load: { ...input.load, users } };
  }

  it("accepts a spike that ends on the last tick", () => {
    expect(loadScenario(withUsers({ pattern: "spike", base: 1, peak: 2, atTick: 590, durationTicks: 10 })).ok).toBe(true);
  });

  it("rejects a spike that runs past the end of the timeline", () => {
    const result = loadScenario(withUsers({ pattern: "spike", base: 1, peak: 2, atTick: 590, durationTicks: 11 }));
    expect(errorsOf(result)).toEqual([
      "load.users.durationTicks: the spike (ticks 590 to 600) must lie within the timeline (0 to 599)",
    ]);
  });

  it.each(["spike", "dailyPeak"])("rejects a %s whose peak is below its base", (pattern) => {
    const extra = pattern === "spike" ? { atTick: 0, durationTicks: 10 } : { periodTicks: 24 };
    const result = loadScenario(withUsers({ pattern, base: 500, peak: 100, ...extra }));
    expect(errorsOf(result)).toEqual(["load.users.peak: peak (100) must be at least base (500)"]);
  });

  it("accepts a peak equal to the base", () => {
    expect(loadScenario(withUsers({ pattern: "dailyPeak", base: 100, peak: 100, periodTicks: 1 })).ok).toBe(true);
  });

  it("rejects a dailyPeak with a period of less than one tick", () => {
    const result = loadScenario(withUsers({ pattern: "dailyPeak", base: 1, peak: 2, periodTicks: 0 }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(["load.users.periodTicks"]);
  });
});

describe("loadScenario: versions and bad input", () => {
  it.each([undefined, null, 42, "{}", [], true])("rejects the non-object input %j without throwing", (input) => {
    expect(() => loadScenario(input)).not.toThrow();
    expect(errorsOf(loadScenario(input))).toEqual(["scenario must be a JSON object"]);
  });

  it("rejects a missing version without throwing", () => {
    const input: Record<string, unknown> = onlineShop();
    delete input["formatVersion"];
    expect(errorsOf(loadScenario(input))).toEqual(["formatVersion: missing format version"]);
  });

  it("rejects a future version without throwing", () => {
    expect(errorsOf(loadScenario({ ...onlineShop(), formatVersion: 99 }))).toEqual([
      "formatVersion: format version 99 is newer than this engine supports (1)",
    ]);
  });

  it("rejects a BigInt version without throwing", () => {
    expect(errorsOf(loadScenario({ ...onlineShop(), formatVersion: 1n }))).toEqual([
      "formatVersion: format version must be a positive integer, got 1n",
    ]);
  });

  it("rejects a Map instead of a plain object", () => {
    expect(errorsOf(loadScenario(new Map()))).toEqual(["scenario must be a JSON object"]);
  });

  it.each(["formatVersion", "title"])("returns an error instead of throwing when the %s getter throws", (key) => {
    const input = Object.defineProperty(onlineShop(), key, {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    let result: LoadScenarioResult | undefined;
    expect(() => {
      result = loadScenario(input);
    }).not.toThrow();
    expect(result).toEqual({ ok: false, errors: [{ path: "", message: "could not load scenario: boom" }] });
  });

  it("keeps the name of an error that is not a plain Error, e.g. a TypeError", () => {
    const input = Object.defineProperty(onlineShop(), "title", {
      enumerable: true,
      get() {
        throw new TypeError("boom");
      },
    });
    expect(loadScenario(input)).toEqual({ ok: false, errors: [{ path: "", message: "could not load scenario: TypeError: boom" }] });
  });

  it("returns an error even when the thrown value cannot be turned into a string", () => {
    const input = Object.defineProperty(onlineShop(), "formatVersion", {
      enumerable: true,
      get() {
        throw Object.create(null);
      },
    });
    let result: LoadScenarioResult | undefined;
    expect(() => {
      result = loadScenario(input);
    }).not.toThrow();
    expect(result).toEqual({
      ok: false,
      errors: [{ path: "", message: "could not load scenario: a thrown value of type object" }],
    });
  });

  it("rejects a misspelled key, pointing at the typo", () => {
    const { title, ...rest } = onlineShop();
    expect(errorsOf(loadScenario({ ...rest, titel: title }))).toEqual([
      "title: Invalid input: expected string, received undefined",
      "titel: unknown field",
    ]);
  });

  it("rejects an unknown key deep inside the scenario", () => {
    const input = onlineShop();
    input.incidents = [{ atTick: 1, label: "Slow", operations: [{ op: "setHealth", node: "db", health: "down", facter: 0.5 }] }];
    expect(errorsOf(loadScenario(input))).toEqual(["incidents[0].operations[0].facter: unknown field"]);
  });

  it("rejects a non-integer version", () => {
    expect(errorsOf(loadScenario({ ...onlineShop(), formatVersion: 1.5 }))).toEqual([
      "formatVersion: format version must be a positive integer, got 1.5",
    ]);
  });
});
