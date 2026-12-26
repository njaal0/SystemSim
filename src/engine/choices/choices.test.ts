import { describe, expect, it } from "vitest";

import { MAX_SERVERS } from "../scenario/limits.ts";
import { loadScenario } from "../scenario/load.ts";
import { step } from "../session.ts";
import { createSimulation } from "../simulation/create.ts";
import type { SimState } from "../simulation/state.ts";
import { addAppServer } from "./addAppServer.ts";
import { addCache } from "./addCache.ts";
import { addDatabaseIndex } from "./addDatabaseIndex.ts";
import { choiceIds, getChoice } from "./registry.ts";
import { firstNodeOfType } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import { upgradeDatabase } from "./upgradeDatabase.ts";

type Nodes = Array<{ id: string; type: string; config: Record<string, unknown> }>;
type Edges = Array<{ from: string; to: string; retries?: number }>;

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
  it("has the four first-version choices, each under its own id", () => {
    expect(choiceIds()).toEqual(["addAppServer", "upgradeDatabase", "addDatabaseIndex", "addCache"]);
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
    for (const choice of [upgradeDatabase, addDatabaseIndex, addCache]) {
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
