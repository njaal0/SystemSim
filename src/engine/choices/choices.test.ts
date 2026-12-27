import { describe, expect, it } from "vitest";

import { MAX_SERVERS } from "../scenario/limits.ts";
import { loadScenario } from "../scenario/load.ts";
import { step } from "../session.ts";
import { createSimulation } from "../simulation/create.ts";
import { applyOperations } from "../simulation/operations.ts";
import { retriesDue } from "../simulation/retries.ts";
import type { SimState } from "../simulation/state.ts";
import { addAppServer } from "./addAppServer.ts";
import { addCache } from "./addCache.ts";
import { addDatabaseIndex } from "./addDatabaseIndex.ts";
import { addReadReplica } from "./addReadReplica.ts";
import { choiceIds, getChoice } from "./registry.ts";
import { firstNodeOfType } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import { upgradeDatabase } from "./upgradeDatabase.ts";

type Nodes = Array<{ id: string; type: string; config: Record<string, unknown> }>;
type Edges = Array<{ from: string; to: string; retries?: number; classes?: Array<"read" | "write"> }>;

const SHOP_NODES: Nodes = [
  { id: "lb", type: "loadBalancer", config: {} },
  { id: "app", type: "appServer", config: { servers: 2 } },
  { id: "db", type: "database", config: { cores: 4, serviceTimeMs: { read: 8, write: 15 } } },
];
const SHOP_EDGES: Edges = [
  { from: "lb", to: "app" },
  { from: "app", to: "db", retries: 2 },
];

/** A simulation of the given graph (default LB -> app -> db), offering every choice. */
function sim(nodes: Nodes = SHOP_NODES, edges: Edges = SHOP_EDGES): SimState {
  const loaded = loadScenario({
    formatVersion: 1,
    id: "choices-test",
    title: "Choices test",
    summary: "An online shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks: 100 },
    architecture: { nodes, edges, entry: "lb" },
    load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [],
    availableChoices: choiceIds(),
  });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const created = createSimulation(loaded.scenario);
  if (!created.ok) throw new Error(JSON.stringify(created.errors));
  return created.state;
}

/** The shop with one node's config replaced (as if the scenario had declared it). */
function withConfig(id: string, config: Record<string, unknown>): SimState {
  return sim(SHOP_NODES.map((n) => (n.id === id ? { ...n, config } : n)));
}

/** Makes a choice through `step` and returns the new state; fails the test if it was rejected. */
function choose(state: SimState, choiceId: string): SimState {
  const { state: next, metrics } = step(state, [{ type: "choose", choiceId }]);
  const rejection = metrics.events.find((e) => e.kind === "rejected");
  if (rejection !== undefined) throw new Error(rejection.text);
  return next;
}

describe("choices registry", () => {
  it("has the five choices, each under its own id", () => {
    expect(choiceIds()).toEqual(["addAppServer", "upgradeDatabase", "addDatabaseIndex", "addCache", "addReadReplica"]);
    for (const id of choiceIds()) {
      const choice = getChoice(id);
      expect(choice?.id).toBe(id);
      expect(choice?.label).not.toBe("");
      expect(choice?.description).not.toBe("");
      expect(choice?.notes.length).toBeGreaterThan(0);
    }
  });

  it.each(["toString", "__proto__", "hasOwnProperty", "addcache", ""])("does not find %j", (id) => {
    expect(getChoice(id)).toBeUndefined();
  });

  it("every choice's operations are plain JSON", () => {
    const state = sim();
    for (const id of choiceIds()) {
      const operations = getChoice(id)!.operations(state);
      expect(JSON.parse(JSON.stringify(operations))).toEqual(operations);
    }
  });
});

describe("choice targets", () => {
  it("is the first node of the type in declaration order", () => {
    const nodes: Nodes = [
      { id: "lb", type: "loadBalancer", config: {} },
      { id: "app-b", type: "appServer", config: { servers: 5 } },
      { id: "app-a", type: "appServer", config: { servers: 1 } },
      { id: "db", type: "database", config: {} },
    ];
    const edges: Edges = [
      { from: "lb", to: "app-b" },
      { from: "lb", to: "app-a" },
      { from: "app-b", to: "db" },
      { from: "app-a", to: "db" },
    ];
    const state = sim(nodes, edges);
    expect(firstNodeOfType(state, "appServer")?.id).toBe("app-b");
    expect(addAppServer.operations(state)).toEqual([{ op: "setConfig", node: "app-b", patch: { servers: 6 } }]);
  });

  it("a choice with no target node is unavailable and produces no operations", () => {
    const state = sim(SHOP_NODES.slice(0, 2), SHOP_EDGES.slice(0, 1));
    for (const choice of [upgradeDatabase, addDatabaseIndex, addCache, addReadReplica]) {
      expect(choice.isAvailable(state)).toBe(false);
      expect(choice.operations(state)).toEqual([]);
    }
  });
});

describe("addAppServer", () => {
  it("adds one server to the first app server", () => {
    expect(addAppServer.operations(sim())).toEqual([{ op: "setConfig", node: "app", patch: { servers: 3 } }]);
    expect(choose(sim(), "addAppServer").nodes[1]!.config).toMatchObject({ servers: 3 });
  });

  it("is available while there are fewer than 32 servers", () => {
    expect(CHOICE_TUNING.maxAppServers).toBe(32);
    expect(addAppServer.isAvailable(withConfig("app", { servers: 31 }))).toBe(true);
    expect(addAppServer.isAvailable(withConfig("app", { servers: 32 }))).toBe(false);
  });

  it("notes what it does to in-memory sessions", () => {
    expect(addAppServer.notes).toEqual([
      "With more than one app server, sessions kept in memory break unless users always reach the same server. A shared session store fixes this.",
    ]);
  });
});

describe("upgradeDatabase", () => {
  it("doubles the first database's cores", () => {
    expect(upgradeDatabase.operations(sim())).toEqual([{ op: "setConfig", node: "db", patch: { cores: 8 } }]);
  });

  it("caps the cores at 64", () => {
    expect(upgradeDatabase.operations(withConfig("db", { cores: 40 }))).toEqual([
      { op: "setConfig", node: "db", patch: { cores: 64 } },
    ]);
  });

  it("is available while there are fewer than 64 cores", () => {
    expect(upgradeDatabase.isAvailable(withConfig("db", { cores: 63 }))).toBe(true);
    expect(upgradeDatabase.isAvailable(withConfig("db", { cores: 64 }))).toBe(false);
  });

  it("notes the ceiling and the downtime", () => {
    expect(upgradeDatabase.notes).toHaveLength(2);
    expect(upgradeDatabase.notes[0]).toMatch(/ceiling/);
    expect(upgradeDatabase.notes[1]).toMatch(/failover or some downtime/);
  });
});

// The component configs cap servers and cores at MAX_SERVERS. The choices'
// own caps sit below it, so a choice can never ask for more; if one did,
// setConfig would reject it against the same schema, as a "rejected" event.
describe("choices and MAX_SERVERS", () => {
  it("cap app servers and cores below MAX_SERVERS", () => {
    expect(CHOICE_TUNING.maxAppServers).toBeLessThanOrEqual(MAX_SERVERS);
    expect(CHOICE_TUNING.maxDatabaseCores).toBeLessThanOrEqual(MAX_SERVERS);
  });

  it("are unavailable at MAX_SERVERS", () => {
    expect(addAppServer.isAvailable(withConfig("app", { servers: MAX_SERVERS }))).toBe(false);
    expect(upgradeDatabase.isAvailable(withConfig("db", { cores: MAX_SERVERS }))).toBe(false);
  });
});

describe("addDatabaseIndex", () => {
  it("makes reads 4 times faster, writes 15% slower and storage 30% bigger", () => {
    const [operation] = addDatabaseIndex.operations(sim());
    expect(operation).toEqual({
      op: "setConfig",
      node: "db",
      patch: { serviceTimeMs: { read: 2, write: 15 * 1.15 }, storageGb: 100 * 1.3 },
    });
  });

  it("raises the monthly cost, because the index takes storage", () => {
    const state = sim();
    const cost = (s: SimState) => step(s).metrics.monthlyCostUsd;
    expect(cost(choose(state, "addDatabaseIndex"))).toBeGreaterThan(cost(state));
  });

  it("is available once", () => {
    const state = sim();
    expect(addDatabaseIndex.isAvailable(state)).toBe(true);
    const indexed = choose(state, "addDatabaseIndex");
    expect(indexed.appliedChoices).toEqual(["addDatabaseIndex"]);
    expect(addDatabaseIndex.isAvailable(indexed)).toBe(false);
  });

  it("indexes a read replica too, scaling the replica's own numbers", () => {
    const replicated = choose(sim(), "addReadReplica");
    expect(addDatabaseIndex.operations(replicated)).toEqual([
      { op: "setConfig", node: "db", patch: { serviceTimeMs: { read: 2, write: 15 * 1.15 }, storageGb: 100 * 1.3 } },
      { op: "setConfig", node: "replica", patch: { serviceTimeMs: { read: 2, write: 15 * 1.15 }, storageGb: 100 * 1.3 } },
    ]);
    // Through step: the replica ends up as fast as one copied from an indexed database.
    const indexed = choose(replicated, "addDatabaseIndex");
    expect(firstNodeOfType(indexed, "readReplica")?.config).toEqual({
      cores: 4,
      serviceTimeMs: { read: 2, write: 15 * 1.15 },
      timeoutMs: 5000,
      storageGb: 130,
    });
  });

  it("uses each replica's own service times and storage, which may differ from the database's", () => {
    const nodes: Nodes = [
      ...SHOP_NODES,
      { id: "replica", type: "readReplica", config: { cores: 2, serviceTimeMs: { read: 12, write: 20 }, storageGb: 50 } },
    ];
    const state = sim(nodes, [...SHOP_EDGES, { from: "app", to: "replica", classes: ["read"] }]);
    expect(addDatabaseIndex.operations(state)[1]).toEqual({
      op: "setConfig",
      node: "replica",
      patch: { serviceTimeMs: { read: 3, write: 20 * 1.15 }, storageGb: 50 * 1.3 },
    });
  });

  it("notes slower writes and extra storage", () => {
    expect(addDatabaseIndex.notes).toEqual([
      "Every write must also update the index, so writes get slightly slower.",
      "The index takes up extra storage.",
    ]);
  });
});

describe("addCache", () => {
  it("is one insertNode of a cold cache on app -> db", () => {
    expect(addCache.operations(sim())).toEqual([
      { op: "insertNode", node: { id: "cache", type: "cache", config: { startWarm: false } }, from: "app", to: "db" },
    ]);
  });

  it("really inserts the cache when chosen", () => {
    const state = choose(sim(), "addCache");
    expect(state.nodes.map((n) => n.id)).toEqual(["lb", "app", "db", "cache"]);
    // It started cold and has run for one tick: one 60th of the way to warm.
    expect(state.nodes[3]!.state).toMatchObject({ warmth: 1 / 60 });
    expect(state.edges.map((e) => `${e.from}->${e.to}:${e.retries}`)).toEqual(["lb->app:0", "app->cache:0", "cache->db:2"]);
  });

  it("is unavailable once there is a cache, or without an app -> db edge", () => {
    expect(addCache.isAvailable(sim())).toBe(true);
    expect(addCache.isAvailable(choose(sim(), "addCache"))).toBe(false);

    // An app server and a database, but not connected directly.
    const apart = sim(SHOP_NODES, SHOP_EDGES.slice(0, 1));
    expect(addCache.isAvailable(apart)).toBe(false);
  });

  it("picks an unused node id", () => {
    const nodes: Nodes = [...SHOP_NODES, { id: "cache", type: "loadBalancer", config: {} }];
    const state = sim(nodes, [...SHOP_EDGES, { from: "lb", to: "cache" }]);
    const inserted = addCache.operations(state)[0];
    expect(inserted?.op === "insertNode" && inserted.node.id).toBe("cache-2");
  });

  it("notes stale data and the load falling back on the database", () => {
    expect(addCache.notes).toEqual([
      "Users may see stale data for up to the cache's expiry time.",
      "If the cache fails, the database takes the full load again.",
    ]);
  });
});

/** The edges as `from->to:retries`, with `[classes]` for an edge limited to some classes. */
function edgeList(state: SimState): string[] {
  return state.edges.map((e) => `${e.from}->${e.to}:${e.retries}${e.classes === undefined ? "" : `[${e.classes.join(",")}]`}`);
}

describe("addReadReplica", () => {
  it("is one addNode of a replica as big as the database, with a reads-only edge copying app -> db's retries", () => {
    expect(addReadReplica.operations(sim())).toEqual([
      {
        op: "addNode",
        node: {
          id: "replica",
          type: "readReplica",
          config: { cores: 4, serviceTimeMs: { read: 8, write: 15 }, timeoutMs: 5000, storageGb: 100 },
        },
        edges: [{ from: "app", to: "replica", retries: 2, classes: ["read"] }],
      },
    ]);
  });

  it("really adds the replica, which takes half the reads and none of the writes", () => {
    const state = choose(sim(), "addReadReplica");
    expect(state.nodes.map((n) => `${n.id}:${n.type}`)).toEqual([
      "lb:loadBalancer",
      "app:appServer",
      "db:database",
      "replica:readReplica",
    ]);
    expect(edgeList(state)).toEqual(["lb->app:0", "app->db:2", "app->replica:2[read]"]);
    // 90% reads: the replica gets half the reads the app sends on, the
    // database the other half and every write.
    const { metrics } = step(state);
    const sent = metrics.nodes["app"]!.forwardedRps;
    expect(sent).toBeGreaterThan(0);
    expect(metrics.nodes["replica"]?.arrivalsRps).toBeCloseTo(0.45 * sent, 6);
    expect(metrics.nodes["db"]?.arrivalsRps).toBeCloseTo(0.55 * sent, 6);
  });

  it("copies the database as it is when chosen, e.g. after an index", () => {
    const indexed = choose(sim(), "addDatabaseIndex");
    const [operation] = addReadReplica.operations(indexed);
    expect(operation?.op === "addNode" && operation.node.config).toEqual({
      cores: 4,
      serviceTimeMs: { read: 2, write: 15 * 1.15 },
      timeoutMs: 5000,
      storageGb: 130,
    });
  });

  it("costs as much as a second database of the same size", () => {
    const cost = (s: SimState) => step(s).metrics.monthlyCostUsd;
    const base = sim();
    const dbCost = 30 + 40 * 4 + 0.2 * 100;
    expect(cost(choose(base, "addReadReplica")) - cost(base)).toBeCloseTo(dbCost, 9);
  });

  it("is unavailable once there is a replica, or without an edge into the database for every class", () => {
    expect(addReadReplica.isAvailable(sim())).toBe(true);
    expect(addReadReplica.isAvailable(choose(sim(), "addReadReplica"))).toBe(false);
    // A database nobody calls.
    expect(addReadReplica.isAvailable(sim(SHOP_NODES, SHOP_EDGES.slice(0, 1)))).toBe(false);
  });

  it("treats an edge whose classes list every class as one that carries every class", () => {
    const state = sim(SHOP_NODES, [
      { from: "lb", to: "app" },
      { from: "app", to: "db", retries: 2, classes: ["read", "write"] },
    ]);
    expect(addReadReplica.isAvailable(state)).toBe(true);
    expect(addReadReplica.operations(state)[0]).toMatchObject({
      edges: [{ from: "app", to: "replica", retries: 2, classes: ["read"] }],
    });
  });

  it("feeds the replica from the first edge into the database, e.g. the cache in front of it", () => {
    const cached = choose(sim(), "addCache");
    expect(addReadReplica.operations(cached)[0]).toMatchObject({
      edges: [{ from: "cache", to: "replica", retries: 2, classes: ["read"] }],
    });
  });

  it("skips edges into the database that are limited to some classes, when picking the upstream node", () => {
    const nodes: Nodes = [...SHOP_NODES, { id: "jobs", type: "appServer", config: {} }];
    // jobs sends only reads to the db; its edge comes before app's.
    const edges: Edges = [
      { from: "lb", to: "jobs" },
      { from: "lb", to: "app" },
      { from: "jobs", to: "db", classes: ["read"] },
      { from: "jobs", to: "app", classes: ["write"] },
      { from: "app", to: "db", retries: 2 },
    ];
    expect(addReadReplica.operations(sim(nodes, edges))[0]).toMatchObject({
      edges: [{ from: "app", to: "replica", retries: 2, classes: ["read"] }],
    });
  });

  it("picks an unused node id", () => {
    const nodes: Nodes = [...SHOP_NODES, { id: "replica", type: "loadBalancer", config: {} }];
    const state = sim(nodes, [...SHOP_EDGES, { from: "lb", to: "replica" }]);
    const [operation] = addReadReplica.operations(state);
    expect(operation?.op === "addNode" && operation.node.id).toBe("replica-2");
  });

  it("notes replication lag, the cost and that writes still go to one database", () => {
    expect(addReadReplica.notes).toEqual([
      "The copy runs slightly behind the database, so a product page can show a slightly old stock count or price for a moment.",
      "It is as big as the database is now, and costs as much.",
      "Every order still goes to the one database, so it does not help with writes.",
    ]);
  });
});

describe("addCache after addReadReplica", () => {
  it("puts the cache in front of both databases, in one all-or-nothing list", () => {
    const replicated = choose(sim(), "addReadReplica");
    expect(addCache.operations(replicated)).toEqual([
      { op: "insertNode", node: { id: "cache", type: "cache", config: { startWarm: false } }, from: "app", to: "db" },
      { op: "removeEdge", from: "app", to: "replica" },
      { op: "addEdge", from: "cache", to: "replica", retries: 2, classes: ["read"] },
    ]);
  });

  it("gives app -> cache -> db and cache -(read)-> replica, and the next step runs", () => {
    const cached = choose(choose(sim(), "addReadReplica"), "addCache");
    expect(edgeList(cached)).toEqual(["lb->app:0", "app->cache:0", "cache->db:2", "cache->replica:2[read]"]);
    const { metrics } = step(cached);
    expect(metrics.events.filter((e) => e.kind === "rejected")).toEqual([]);
    // Every read miss is shared equally; every write goes to the database.
    const cache = metrics.nodes["cache"]!;
    const replica = metrics.nodes["replica"]!;
    const db = metrics.nodes["db"]!;
    expect(replica.arrivalsRps).toBeGreaterThan(0);
    expect(db.arrivalsRps + replica.arrivalsRps).toBeCloseTo(cache.forwardedRps, 6);
    // Writes are 10% of what the cache accepts.
    expect(db.arrivalsRps - replica.arrivalsRps).toBeCloseTo(0.1 * cache.servedRps, 6);
  });

  it("loses only the retries in flight on app -> replica (step.ts counts them as failures)", () => {
    const replicated = choose(sim(), "addReadReplica");
    const appToReplica = replicated.edges.find((e) => e.from === "app" && e.to === "replica")!;
    const applied = applyOperations(replicated, addCache.operations(replicated));
    if (!applied.ok) throw new Error(JSON.stringify(applied.errors));
    expect(applied.lostRetries).toEqual(retriesDue(appToReplica));
    // A healthy replica fails almost nothing (a few random timeouts), so almost nothing is lost.
    expect(applied.lostRetries.read + applied.lostRetries.write).toBeLessThan(1e-3);
  });

  it("reports retries in flight on app -> replica as failed requests when the replica is overloaded", () => {
    // 1 core at 100 ms a read: far too small for 90 reads per second.
    const slow = withConfig("db", { cores: 1, serviceTimeMs: { read: 100, write: 100 }, timeoutMs: 500 });
    let state = choose(slow, "addReadReplica");
    for (let i = 0; i < 20; i++) state = step(state).state;
    const due = retriesDue(state.edges.find((e) => e.to === "replica")!);
    const lost = due.read + due.write;
    expect(lost).toBeGreaterThan(1);

    const { metrics, state: next } = step(state, [{ type: "choose", choiceId: "addCache" }]);
    expect(edgeList(next)).toContain("cache->replica:2[read]");
    expect(metrics.events).toContainEqual({
      kind: "note",
      text: expect.stringContaining(`${lost.toFixed(1)} requests per second that were waiting to be retried failed`) as unknown,
    });
    expect(metrics.failedRps).toBeGreaterThanOrEqual(lost);
  });
});
