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
import { restartCache } from "./restartCache.ts";
import { shedBrowsing } from "./shedBrowsing.ts";
import { stopShedding } from "./stopShedding.ts";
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
  it("has the eight choices, each under its own id", () => {
    expect(choiceIds()).toEqual([
      "addAppServer",
      "upgradeDatabase",
      "addDatabaseIndex",
      "addCache",
      "addReadReplica",
      "shedBrowsing",
      "stopShedding",
      "restartCache",
    ]);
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
    for (const choice of [upgradeDatabase, addDatabaseIndex, addCache, addReadReplica, restartCache]) {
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

  it("upgrades a read replica too, scaling its cores with the database's", () => {
    const replicated = choose(sim(), "addReadReplica");
    expect(upgradeDatabase.operations(replicated)).toEqual([
      { op: "setConfig", node: "db", patch: { cores: 8 } },
      { op: "setConfig", node: "replica", patch: { cores: 8 } },
    ]);
    const upgraded = choose(choose(replicated, "upgradeDatabase"), "upgradeDatabase");
    expect(firstNodeOfType(upgraded, "database")?.config).toMatchObject({ cores: 16 });
    expect(firstNodeOfType(upgraded, "readReplica")?.config).toMatchObject({ cores: 16 });
  });

  it("doubles each replica's own cores, capped, and leaves a replica already at the cap alone", () => {
    const nodes: Nodes = [
      ...SHOP_NODES,
      { id: "replica", type: "readReplica", config: { cores: 40 } },
      { id: "replica-2", type: "readReplica", config: { cores: 64 } },
      { id: "replica-3", type: "readReplica", config: { cores: 2 } },
    ];
    const edges: Edges = [
      ...SHOP_EDGES,
      { from: "app", to: "replica", classes: ["read"] },
      { from: "app", to: "replica-2", classes: ["read"] },
      { from: "app", to: "replica-3", classes: ["read"] },
    ];
    expect(upgradeDatabase.operations(sim(nodes, edges))).toEqual([
      { op: "setConfig", node: "db", patch: { cores: 8 } },
      { op: "setConfig", node: "replica", patch: { cores: 64 } },
      { op: "setConfig", node: "replica-3", patch: { cores: 4 } },
    ]);
  });

  it("is unavailable once the database is at the cap, even if a replica is smaller (only possible in a hand-edited state)", () => {
    const nodes: Nodes = [
      ...SHOP_NODES.map((n) => (n.id === "db" ? { ...n, config: { cores: 64 } } : n)),
      { id: "replica", type: "readReplica", config: { cores: 4 } },
    ];
    const edges: Edges = [...SHOP_EDGES, { from: "app", to: "replica", classes: ["read"] }];
    expect(upgradeDatabase.isAvailable(sim(nodes, edges))).toBe(false);
    expect(upgradeDatabase.operations(sim(nodes, edges))).toEqual([]);
  });

  it("gives the same database and replica either way round: replica then upgrade, or upgrade then replica", () => {
    const configs = (state: SimState) => [
      firstNodeOfType(state, "database")?.config,
      firstNodeOfType(state, "readReplica")?.config,
    ];
    const replicaFirst = choose(choose(sim(), "addReadReplica"), "upgradeDatabase");
    const upgradeFirst = choose(choose(sim(), "upgradeDatabase"), "addReadReplica");
    expect(configs(replicaFirst)).toEqual(configs(upgradeFirst));
    expect(firstNodeOfType(replicaFirst, "readReplica")?.config).toMatchObject({ cores: 8 });
  });

  it("notes the ceiling, the downtime and that a replica is upgraded too", () => {
    expect(upgradeDatabase.notes).toHaveLength(3);
    expect(upgradeDatabase.notes[0]).toMatch(/ceiling/);
    expect(upgradeDatabase.notes[1]).toMatch(/failover or some downtime/);
    expect(upgradeDatabase.notes[2]).toBe("A read replica is upgraded too, so it stays as big as the database, and costs as much.");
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

describe("shedBrowsing and stopShedding", () => {
  const shedShare = (state: SimState): unknown =>
    (state.nodes.find((n) => n.id === "lb")?.config as { shedReadShare?: unknown }).shedReadShare;

  it("shedBrowsing sets the first load balancer's shedReadShare to the tuned share, 0.6", () => {
    expect(CHOICE_TUNING.shedReadShare).toBe(0.6);
    expect(shedBrowsing.operations(sim())).toEqual([{ op: "setConfig", node: "lb", patch: { shedReadShare: 0.6 } }]);
    expect(shedShare(choose(sim(), "shedBrowsing"))).toBe(0.6);
  });

  it("states the share plainly, and that orders always go through", () => {
    expect(shedBrowsing.description).toBe(
      'The load balancer turns away 6 in 10 page views with a "busy, try again soon" page. Writes, such as orders, always go through.',
    );
  });

  it("turns away that share of reads at the load balancer, as failures, and no writes", () => {
    // sim(): 100 rps, 90 reads and 10 writes.
    const { metrics } = step(sim(), [{ type: "choose", choiceId: "shedBrowsing" }]);
    expect(metrics.nodes["lb"]?.failedRps).toBeCloseTo(0.6 * 90, 6);
    expect(metrics.nodes["db"]?.arrivalsRps).toBeCloseTo(0.4 * 90 + 10, 6);
    expect(metrics.failedRps).toBeCloseTo(0.6 * 90, 6);
  });

  it("stopShedding sets it back to 0", () => {
    const shedding = choose(sim(), "shedBrowsing");
    expect(stopShedding.operations(shedding)).toEqual([{ op: "setConfig", node: "lb", patch: { shedReadShare: 0 } }]);
    const stopped = choose(shedding, "stopShedding");
    expect(shedShare(stopped)).toBe(0);
    const { metrics } = step(stopped);
    expect(metrics.nodes["lb"]?.failedRps).toBeCloseTo(0, 6);
  });

  it("shedBrowsing is available while nothing is shed, stopShedding while something is", () => {
    const state = sim();
    expect(shedBrowsing.isAvailable(state)).toBe(true);
    expect(stopShedding.isAvailable(state)).toBe(false);
    const shedding = choose(state, "shedBrowsing");
    expect(shedBrowsing.isAvailable(shedding)).toBe(false);
    expect(stopShedding.isAvailable(shedding)).toBe(true);
    const stopped = choose(shedding, "stopShedding");
    expect(shedBrowsing.isAvailable(stopped)).toBe(true);
    expect(stopShedding.isAvailable(stopped)).toBe(false);
  });

  it("acts on a share set some other way too, e.g. by the scenario", () => {
    const shedding = withConfig("lb", { shedReadShare: 0.25 });
    expect(shedBrowsing.isAvailable(shedding)).toBe(false);
    expect(stopShedding.isAvailable(shedding)).toBe(true);
  });

  it("are unavailable without a load balancer", () => {
    const nodes: Nodes = SHOP_NODES.slice(1);
    const loaded = loadScenario({
      formatVersion: 1,
      id: "no-lb",
      title: "No load balancer",
      summary: "An online shop.",
      app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
      timeline: { durationTicks: 10 },
      architecture: { nodes, edges: [{ from: "app", to: "db" }], entry: "app" },
      load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
      incidents: [],
      availableChoices: choiceIds(),
    });
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
    const created = createSimulation(loaded.scenario);
    if (!created.ok) throw new Error(JSON.stringify(created.errors));
    for (const choice of [shedBrowsing, stopShedding]) {
      expect(choice.isAvailable(created.state)).toBe(false);
      expect(choice.operations(created.state)).toEqual([]);
    }
  });

  it("are unavailable when the load balancer is not the entry", () => {
    // app -> lb -> db: turned-away reads would come back to the app as
    // failures, and app -> lb retries them.
    const loaded = loadScenario({
      formatVersion: 1,
      id: "inner-lb",
      title: "Load balancer behind the app",
      summary: "An online shop.",
      app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
      timeline: { durationTicks: 10 },
      architecture: {
        nodes: [
          { id: "app", type: "appServer", config: { servers: 2 } },
          { id: "lb", type: "loadBalancer", config: {} },
          { id: "db", type: "database", config: { cores: 4, serviceTimeMs: { read: 8, write: 15 } } },
        ],
        edges: [
          { from: "app", to: "lb", retries: 2 },
          { from: "lb", to: "db" },
        ],
        entry: "app",
      },
      load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
      incidents: [],
      availableChoices: choiceIds(),
    });
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
    const created = createSimulation(loaded.scenario);
    if (!created.ok) throw new Error(JSON.stringify(created.errors));
    for (const choice of [shedBrowsing, stopShedding]) {
      expect(choice.isAvailable(created.state)).toBe(false);
      expect(choice.operations(created.state)).toEqual([]);
    }
    // Also when the scenario already sets a share on it: stopShedding does not act on it either.
    const shedding: SimState = {
      ...created.state,
      nodes: created.state.nodes.map((n) => (n.id === "lb" ? { ...n, config: { ...(n.config as object), shedReadShare: 0.5 } } : n)),
    };
    expect(stopShedding.isAvailable(shedding)).toBe(false);
  });

  it("notes visitors leaving or coming back, that it stays on, and the error rate", () => {
    expect(shedBrowsing.notes).toHaveLength(3);
    expect(shedBrowsing.notes[0]).toMatch(/does not model them coming back/);
    expect(shedBrowsing.notes[1]).toMatch(/stays on until you stop it/);
    expect(shedBrowsing.notes[2]).toBe(
      "Turned-away views count as failed requests, so the error rate goes up while it is on.",
    );
  });
});

describe("restartCache", () => {
  const CACHE_NODES: Nodes = [
    ...SHOP_NODES,
    { id: "cache", type: "cache", config: { hitRate: 0.9, warmupSeconds: 10 } },
  ];
  const CACHE_EDGES: Edges = [
    { from: "lb", to: "app" },
    { from: "app", to: "cache" },
    { from: "cache", to: "db", retries: 2 },
  ];
  const withCache = (): SimState => sim(CACHE_NODES, CACHE_EDGES);

  /** The state with a node's health set, as an incident would. */
  function withHealth(state: SimState, node: string, health: "up" | "down"): SimState {
    const result = applyOperations(state, [{ op: "setHealth", node, health }]);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    return result.state;
  }

  /** The cache crashed and has been down for one tick. */
  function crashed(): SimState {
    return step(withHealth(withCache(), "cache", "down")).state;
  }

  it("is available only while a cache is down", () => {
    expect(restartCache.isAvailable(withCache())).toBe(false);
    expect(restartCache.isAvailable(crashed())).toBe(true);
    expect(restartCache.isAvailable(choose(crashed(), "restartCache"))).toBe(false);
  });

  it("is not available in the crash tick, while the down cache still counts as full", () => {
    // The incident sets the cache down at the start of the tick, before the
    // actions; its warmth only drops when it steps. A restart now would bring
    // it back warm and undo the crash.
    const justDown = withHealth(withCache(), "cache", "down");
    expect(justDown.nodes.find((n) => n.id === "cache")?.state).toMatchObject({ warmth: 1 });
    expect(restartCache.isAvailable(justDown)).toBe(false);
  });

  it("is not available in the crash tick of a cache that was still warming up", () => {
    // Half warm, then down: a restart now would keep half its contents.
    const warming = {
      ...withCache(),
      nodes: withCache().nodes.map((n) => (n.id === "cache" ? { ...n, state: { ...(n.state as object), warmth: 0.5 } } : n)),
    };
    const justDown = withHealth(warming, "cache", "down");
    expect(restartCache.isAvailable(justDown)).toBe(false);
    expect(restartCache.isAvailable(step(justDown).state)).toBe(true);
  });

  it("is rejected through step in the crash tick, so the crash stands", () => {
    const crashAt0: SimState = {
      ...withCache(),
      incidents: [{ atTick: 0, label: "Cache crashes", operations: [{ op: "setHealth", node: "cache", health: "down" }] }],
    };
    const { state: next, metrics } = step(crashAt0, [{ type: "choose", choiceId: "restartCache" }]);
    expect(metrics.events.find((e) => e.kind === "rejected")?.text).toBe('"Restart the cache" is not available right now');
    expect(metrics.nodes["cache"]?.health.status).toBe("down");
    expect(next.nodes.find((n) => n.id === "cache")?.state).toMatchObject({ warmth: 0 });
    // From the next tick on, the cache has warmth 0 and can be restarted.
    expect(restartCache.isAvailable(next)).toBe(true);
  });

  it("is one setHealth up on the first cache that is down and has warmth 0", () => {
    const nodes: Nodes = [...CACHE_NODES, { id: "cache-b", type: "cache", config: {} }];
    const edges: Edges = [...CACHE_EDGES, { from: "app", to: "cache-b" }, { from: "cache-b", to: "db" }];
    // Each crash is followed by one tick down, in which the cache empties.
    const bDown = step(withHealth(sim(nodes, edges), "cache-b", "down")).state;
    expect(restartCache.operations(bDown)).toEqual([{ op: "setHealth", node: "cache-b", health: "up" }]);
    const bothDown = step(withHealth(bDown, "cache", "down")).state;
    expect(restartCache.operations(bothDown)).toEqual([{ op: "setHealth", node: "cache", health: "up" }]);
  });

  it("brings the cache back empty: it starts cold and warms up", () => {
    const down = crashed();
    expect(down.nodes.find((n) => n.id === "cache")?.state).toMatchObject({ warmth: 0 });
    const { state, metrics } = step(down, [{ type: "choose", choiceId: "restartCache" }]);
    expect(metrics.nodes["cache"]?.health.status).toBe("up");
    // Cold in the tick it comes back: no hits, so it passes on everything it serves.
    const cache = metrics.nodes["cache"]!;
    expect(cache.servedRps).toBeGreaterThan(0);
    expect(cache.forwardedRps).toBe(cache.servedRps);
    // Then one tenth of the way to warm per tick (warmupSeconds 10), and it starts answering reads.
    expect(state.nodes.find((n) => n.id === "cache")?.state).toMatchObject({ warmth: 0.1 });
    const next = step(state).metrics.nodes["cache"]!;
    expect(next.forwardedRps).toBeLessThan(next.servedRps);
  });

  it("notes that the database stays busy until the cache has warmed up", () => {
    expect(restartCache.notes).toEqual([
      "A restarted cache is empty, so the database stays busy until the cache has warmed up.",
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
      "The copy runs slightly behind the database, so a page can show slightly old data, such as a stock count or a price, for a moment.",
      "It is as big as the database, and costs as much.",
      "Every write, such as an order, still goes to the one database, so it does not help with writes.",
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
