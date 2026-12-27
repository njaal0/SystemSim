import { describe, expect, it } from "vitest";

import { getChoice } from "../choices/registry.ts";
import { totalRate } from "../components/rates.ts";
import { loadScenario } from "../scenario/load.ts";
import type { UserPattern } from "../scenario/schema.ts";
import type { Action, ChoiceLookup, ChoiceRecipe } from "./changes.ts";
import { createSimulation } from "./create.ts";
import type { TickEvent, TickMetrics } from "./metrics.ts";
import { retriesDue } from "./retries.ts";
import type { SimState } from "./state.ts";
import { step as stepWith, type StepResult } from "./step.ts";

/** The core's step with the real choices registry (test files may import it; the core may not). */
const step = (state: SimState, actions: readonly Action[] = []): StepResult => stepWith(state, actions, getChoice);

type Incidents = Array<{ atTick: number; label: string; operations: unknown[] }>;

interface ShopOptions {
  /** Put a (warm) cache between app and db, with this hit rate. */
  cacheHitRate?: number;
  dbCores?: number;
  /** Retries on the edge into the db. */
  retries?: number;
  users?: UserPattern;
  incidents?: Incidents;
  availableChoices?: string[];
  durationTicks?: number;
}

const ALL_CHOICES = ["addAppServer", "upgradeDatabase", "addDatabaseIndex", "addCache", "shedBrowsing", "stopShedding"];

/**
 * LB -> app -> (cache ->) db, 90% reads. Default load 100 rps, well within
 * every node's capacity, so arrivals are easy to predict.
 */
function shop(options: ShopOptions = {}): SimState {
  const { dbCores = 16, retries = 0, durationTicks = 200, incidents = [], availableChoices = ALL_CHOICES } = options;
  const users = options.users ?? { pattern: "steady", users: 100 };
  const nodes: Array<{ id: string; type: string; config: Record<string, unknown> }> = [
    { id: "lb", type: "loadBalancer", config: {} },
    { id: "app", type: "appServer", config: { servers: 2, serviceTimeMs: { read: 2, write: 4 } } },
    { id: "db", type: "database", config: { cores: dbCores, serviceTimeMs: { read: 8, write: 15 } } },
  ];
  const edges: Array<{ from: string; to: string; retries?: number }> = [{ from: "lb", to: "app" }];
  if (options.cacheHitRate === undefined) {
    edges.push({ from: "app", to: "db", retries });
  } else {
    nodes.push({ id: "cache", type: "cache", config: { hitRate: options.cacheHitRate } });
    edges.push({ from: "app", to: "cache" }, { from: "cache", to: "db", retries });
  }

  const loaded = loadScenario({
    formatVersion: 1,
    id: "changes-test",
    title: "Changes test",
    summary: "An online shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks },
    architecture: { nodes, edges, entry: "lb" },
    load: { users, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents,
    availableChoices,
  });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const created = createSimulation(loaded.scenario);
  if (!created.ok) throw new Error(JSON.stringify(created.errors));
  return created.state;
}

/** Actions to pass to `step`, by tick. */
type Schedule = Readonly<Record<number, readonly Action[]>>;

/** Runs `ticks` ticks, passing each tick its scheduled actions. */
function run(state: SimState, ticks: number, schedule: Schedule = {}): { metrics: TickMetrics[]; state: SimState } {
  const metrics: TickMetrics[] = [];
  let current = state;
  for (let i = 0; i < ticks; i++) {
    const result = step(current, schedule[current.tick] ?? []);
    metrics.push(result.metrics);
    current = result.state;
  }
  return { metrics, state: current };
}

function last(metrics: TickMetrics[]): TickMetrics {
  const final = metrics[metrics.length - 1];
  if (final === undefined) throw new Error("empty run");
  return final;
}

function at(metrics: TickMetrics[], tick: number): TickMetrics {
  const found = metrics.find((m) => m.tick === tick);
  if (found === undefined) throw new Error(`no metrics for tick ${tick}`);
  return found;
}

function dbArrivals(metrics: TickMetrics): number {
  const db = metrics.nodes.db;
  if (db === undefined) throw new Error("no db metrics");
  return db.arrivalsRps;
}

function kinds(events: readonly TickEvent[]): string[] {
  return events.map((e) => e.kind);
}

const choose = (choiceId: string): Action => ({ type: "choose", choiceId });

// 100 rps, 90 of them reads. A warm cache with hit rate h ends h × (1 − 0.1)
// of the reads (writes invalidate entries, components/cache.ts).
const NO_CACHE_DB_ARRIVALS = 100;
const warmDbArrivals = (hitRate: number): number => 100 - hitRate * 0.9 * 90;

describe("incidents", () => {
  it("fire at the start of their tick and emit an event with their label", () => {
    const incidents: Incidents = [
      { atTick: 3, label: "Database crashes", operations: [{ op: "setHealth", node: "db", health: "down" }] },
    ];
    const { metrics } = run(shop({ incidents }), 5);
    expect(metrics.map((m) => m.events)).toEqual([[], [], [], [{ kind: "incident", text: "Database crashes" }], []]);
    expect(at(metrics, 2).nodes.db!.health.status).toBe("up");
    // Applied before the flow: the db is already down during tick 3.
    expect(at(metrics, 3).nodes.db!.health.status).toBe("down");
    expect(at(metrics, 3).failedRps).toBeCloseTo(100, 6);
  });

  it("on the same tick are applied in file order", () => {
    const incidents: Incidents = [
      { atTick: 2, label: "Crash", operations: [{ op: "setHealth", node: "db", health: "down" }] },
      { atTick: 2, label: "Failover", operations: [{ op: "setHealth", node: "db", health: "up" }] },
    ];
    const { metrics } = run(shop({ incidents }), 3);
    expect(at(metrics, 2).events.map((e) => e.text)).toEqual(["Crash", "Failover"]);
    expect(at(metrics, 2).nodes.db!.health.status).toBe("up");
  });

  it("that cannot be applied at run time are rejected with an event, leaving the state unchanged", () => {
    // The loader rejects this; a hand-edited saved state could still contain it.
    const base = shop();
    const state: SimState = {
      ...base,
      incidents: [{ atTick: 0, label: "Remove the front door", operations: [{ op: "removeNode", node: "lb" }] }],
    };
    const { metrics, state: next } = step(state);
    expect(metrics.events).toEqual([
      { kind: "incident", text: "Remove the front door" },
      {
        kind: "rejected",
        text: 'Incident "Remove the front door" could not be applied: operations[0].node: cannot remove the entry node "lb"',
      },
    ]);
    expect(next.nodes.map((n) => n.id)).toEqual(["lb", "app", "db"]);
    expect(metrics.completedRps).toBeCloseTo(100, 6);
  });

  it("with a malformed operation in a revived state are rejected with an event, not a throw", () => {
    const revived = JSON.parse(
      JSON.stringify({ ...shop(), incidents: [{ atTick: 0, label: "Corrupt", operations: [{ op: "bogus" }] }] }),
    ) as SimState;
    const { metrics, state } = step(revived);
    expect(kinds(metrics.events)).toEqual(["incident", "rejected"]);
    expect(metrics.events[1]!.text).toBe(
      'Incident "Corrupt" could not be applied: operations[0].op: Invalid discriminator value. ' +
        "Expected 'setConfig' | 'setHealth' | 'addNode' | 'removeNode' | 'removeEdge' | 'addEdge' | 'insertNode'",
    );
    expect(state.nodes).toEqual(step(shop()).state.nodes);
  });

  it("are validated without the user's choices, so one that conflicts with an earlier choice is rejected at run time", () => {
    // Valid at load time: app -> db exists in the scenario. But the user
    // puts a cache on that edge at tick 2, so at tick 5 it is gone.
    const incidents: Incidents = [
      { atTick: 5, label: "Network cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
    ];
    const { metrics, state } = run(shop({ incidents }), 6, { 2: [choose("addCache")] });
    expect(at(metrics, 5).events).toEqual([
      { kind: "incident", text: "Network cut" },
      { kind: "rejected", text: 'Incident "Network cut" could not be applied: operations[0]: there is no edge from "app" to "db"' },
    ]);
    expect(state.edges.map((e) => `${e.from}->${e.to}`)).toEqual(["lb->app", "app->cache", "cache->db"]);
  });
});

describe("incidents that change nothing", () => {
  it("are marked noEffect when a choice already did their work", () => {
    // The cache crashes at tick 2 and comes back by itself at tick 6; the
    // visitor restarts it at tick 4, so the tick 6 incident finds it up.
    const incidents: Incidents = [
      { atTick: 2, label: "Cache crashes", operations: [{ op: "setHealth", node: "cache", health: "down" }] },
      { atTick: 6, label: "Cache is back", operations: [{ op: "setHealth", node: "cache", health: "up" }] },
    ];
    const state = shop({ cacheHitRate: 0.9, incidents, availableChoices: ["restartCache"] });
    const restarted = run(state, 7, { 4: [choose("restartCache")] });
    expect(at(restarted.metrics, 2).events).toEqual([{ kind: "incident", text: "Cache crashes" }]);
    expect(at(restarted.metrics, 6).events).toEqual([{ kind: "incident", text: "Cache is back", noEffect: true }]);

    // Without the restart, the same incident does bring the cache back.
    const waited = run(state, 7);
    expect(at(waited.metrics, 6).events).toEqual([{ kind: "incident", text: "Cache is back" }]);
  });

  it("compare configs, not just health: a setConfig to the same values has no effect, a different value has", () => {
    const incidents: Incidents = [
      { atTick: 1, label: "Same size", operations: [{ op: "setConfig", node: "db", patch: { cores: 16 } }] },
      { atTick: 2, label: "Smaller", operations: [{ op: "setConfig", node: "db", patch: { cores: 8 } }] },
    ];
    const { metrics } = run(shop({ incidents }), 3);
    expect(at(metrics, 1).events).toEqual([{ kind: "incident", text: "Same size", noEffect: true }]);
    expect(at(metrics, 2).events).toEqual([{ kind: "incident", text: "Smaller" }]);
  });

  it("compare the edges too: removing an edge and adding it back with other retries is an effect", () => {
    const readd = (retries: number): unknown[] => [
      { op: "removeEdge", from: "app", to: "db" },
      { op: "addEdge", from: "app", to: "db", retries },
    ];
    const incidents: Incidents = [
      { atTick: 1, label: "Same edge", operations: readd(1) },
      { atTick: 2, label: "More retries", operations: readd(3) },
    ];
    const { metrics } = run(shop({ retries: 1, incidents }), 3);
    expect(at(metrics, 1).events).toEqual([{ kind: "incident", text: "Same edge", noEffect: true }]);
    expect(at(metrics, 2).events).toEqual([{ kind: "incident", text: "More retries" }]);
  });

  it("adding a node, last in the list, is an effect", () => {
    const incidents: Incidents = [
      { atTick: 1, label: "Spare server", operations: [{ op: "addNode", node: { id: "spare", type: "appServer", config: {} }, edges: [{ from: "lb", to: "spare" }] }] },
    ];
    const { metrics } = run(shop({ incidents }), 2);
    expect(at(metrics, 1).events).toEqual([{ kind: "incident", text: "Spare server" }]);
  });

  it("an edge that gains a setting it did not have (classes) is an effect", () => {
    const incidents: Incidents = [
      {
        atTick: 1,
        label: "Classes spelled out",
        operations: [
          { op: "removeEdge", from: "app", to: "db" },
          { op: "addEdge", from: "app", to: "db", classes: ["read", "write"] },
        ],
      },
    ];
    const { metrics } = run(shop({ incidents }), 2);
    expect(at(metrics, 1).events).toEqual([{ kind: "incident", text: "Classes spelled out" }]);
  });

  it("an incident with health degraded, at another factor, is an effect", () => {
    const incidents: Incidents = [
      { atTick: 1, label: "Slow", operations: [{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }] },
      { atTick: 2, label: "Slow again", operations: [{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }] },
      { atTick: 3, label: "Slower", operations: [{ op: "setHealth", node: "db", health: "degraded", factor: 0.25 }] },
    ];
    const { metrics } = run(shop({ incidents }), 4);
    expect(at(metrics, 1).events[0]?.noEffect).toBeUndefined();
    expect(at(metrics, 2).events[0]?.noEffect).toBe(true);
    expect(at(metrics, 3).events[0]?.noEffect).toBeUndefined();
  });

  it("a rejected incident is not marked noEffect: the rejection explains it", () => {
    const base = shop();
    const state: SimState = {
      ...base,
      incidents: [{ atTick: 0, label: "Remove the front door", operations: [{ op: "removeNode", node: "lb" }] }],
    };
    const { metrics } = step(state);
    expect(metrics.events[0]).toEqual({ kind: "incident", text: "Remove the front door" });
  });
});

describe("actions", () => {
  it("an applied choice emits its label, then one note per note, and is recorded", () => {
    const { metrics, state } = step(shop(), [choose("addCache")]);
    expect(metrics.events).toEqual([
      { kind: "choice", text: "Add a cache" },
      { kind: "note", text: "Users may see stale data for up to the cache's expiry time." },
      { kind: "note", text: "If the cache fails, the database takes the full load again." },
    ]);
    expect(state.appliedChoices).toEqual(["addCache"]);
  });

  it.each<[string, string[], string, string]>([
    ["not offered by the scenario", ["addAppServer"], "addCache", 'The choice "addCache" is not offered in this scenario'],
    ["offered but not registered", ["teleport"], "teleport", 'There is no choice "teleport"'],
    ["named after a prototype key", ["toString"], "toString", 'There is no choice "toString"'],
  ])("rejects a choice %s, without throwing", (_, availableChoices, choiceId, text) => {
    const state = shop({ availableChoices });
    const { metrics, state: next } = step(state, [choose(choiceId)]);
    expect(metrics.events).toEqual([{ kind: "rejected", text }]);
    expect(next.appliedChoices).toEqual([]);
    expect(next.nodes.map((n) => n.id)).toEqual(state.nodes.map((n) => n.id));
  });

  it("rejects a choice that is not available right now", () => {
    const { metrics, state } = step(shop(), [choose("addCache"), choose("addCache")]);
    expect(kinds(metrics.events)).toEqual(["choice", "note", "note", "rejected"]);
    expect(metrics.events[3]!.text).toBe('"Add a cache" is not available right now');
    expect(state.nodes.filter((n) => n.type === "cache")).toHaveLength(1);
  });

  it("applies incidents first, then the actions in order", () => {
    // The incident takes the app to 31 servers; the first choice makes it
    // 32, the limit, so the second is no longer available.
    const incidents: Incidents = [
      { atTick: 0, label: "Autoscaler goes wild", operations: [{ op: "setConfig", node: "app", patch: { servers: 31 } }] },
    ];
    const { metrics, state } = step(shop({ incidents }), [choose("addAppServer"), choose("addAppServer")]);
    expect(kinds(metrics.events)).toEqual(["incident", "choice", "note", "rejected"]);
    expect(state.nodes[1]!.config).toMatchObject({ servers: 32 });
    expect(state.appliedChoices).toEqual(["addAppServer"]);
  });

  it.each([
    [2.5, 2.5],
    [25, 10],
    [-3, 0],
  ])("setTraffic %d sets the multiplier to %d, from this tick on", (multiplier, expected) => {
    const first = step(shop(), [{ type: "setTraffic", multiplier }]);
    expect(first.metrics.events).toEqual([]);
    expect(first.state.trafficMultiplier).toBe(expected);
    expect(first.metrics.offeredRps.total).toBeCloseTo(100 * expected, 6);
    expect(step(first.state).metrics.offeredRps.total).toBeCloseTo(100 * expected, 6);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("setTraffic rejects %d", (multiplier) => {
    const { metrics, state } = step(shop(), [{ type: "setTraffic", multiplier }]);
    expect(kinds(metrics.events)).toEqual(["rejected"]);
    expect(state.trafficMultiplier).toBe(1);
  });

  it.each<[string, unknown, string]>([
    ["an unknown action type", { type: "foo" }, "Unknown action: type: Invalid discriminator value. Expected 'choose' | 'setTraffic'"],
    ["null", null, "Unknown action: Invalid input: expected object, received null"],
    ["a string", "choose", "Unknown action: Invalid input: expected object, received string"],
    ["a choose without a choice id", { type: "choose" }, 'Invalid "choose" action: choiceId: Invalid input: expected string, received undefined'],
    ["a setTraffic with a string", { type: "setTraffic", multiplier: "2" }, 'Invalid "setTraffic" action: multiplier: Invalid input: expected number, received string'],
  ])("rejects %s with an event, without throwing", (_, action, text) => {
    const { metrics, state } = step(shop(), [action as Action, { type: "setTraffic", multiplier: 2 }]);
    expect(metrics.events).toEqual([{ kind: "rejected", text }]);
    // The later, valid action still applies.
    expect(state.trafficMultiplier).toBe(2);
  });

  it("validates a choice's operations, rejecting a bad one (edge retries above 5)", () => {
    const greedy: ChoiceRecipe = {
      label: "Retry harder",
      notes: [],
      isAvailable: () => true,
      operations: () => [
        { op: "addNode", node: { id: "proxy", type: "loadBalancer", config: {} }, edges: [{ from: "app", to: "proxy", retries: 7 }] },
      ],
    };
    const lookup: ChoiceLookup = (id) => (id === "retryHarder" ? greedy : undefined);
    const state = shop({ availableChoices: ["retryHarder"] });
    const { metrics, state: next } = stepWith(state, [choose("retryHarder")], lookup);
    expect(metrics.events).toEqual([
      { kind: "rejected", text: '"Retry harder" could not be applied: operations[0].edges[0].retries: Too big: expected number to be <=5' },
    ]);
    expect(next.nodes.map((n) => n.id)).toEqual(["lb", "app", "db"]);
    expect(next.appliedChoices).toEqual([]);
  });

  it("a choice that cuts off retries in flight ends with a note saying how many failed", () => {
    const cut: ChoiceRecipe = {
      label: "Cut the database off",
      notes: [],
      isAvailable: () => true,
      operations: () => [{ op: "removeEdge", from: "app", to: "db" }],
    };
    const incidents: Incidents = [
      { atTick: 0, label: "Db down", operations: [{ op: "setHealth", node: "db", health: "down" }] },
    ];
    let state = shop({ incidents, retries: 2, availableChoices: ["cut"] });
    state = step(step(state).state).state;
    const inFlight = totalRate(retriesDue(state.edges[1]!));
    expect(inFlight).toBeGreaterThan(0);

    const { metrics } = stepWith(state, [choose("cut")], (id) => (id === "cut" ? cut : undefined));
    expect(metrics.events).toEqual([
      { kind: "choice", text: "Cut the database off" },
      {
        kind: "note",
        text: `${inFlight.toFixed(1)} requests per second that were waiting to be retried failed, because the connection they were retrying was removed.`,
      },
    ]);
    expect(metrics.failedRps).toBeCloseTo(inFlight, 6);
  });

  it("step with no actions is the same as step with an empty list", () => {
    expect(step(shop())).toEqual(step(shop(), []));
  });
});

describe("retries in flight on a removed edge", () => {
  it("count as user-facing failures in the tick the edge is removed", () => {
    // The db is down for two ticks, so retries are in flight on app -> db.
    const incidents: Incidents = [
      { atTick: 0, label: "Db down", operations: [{ op: "setHealth", node: "db", health: "down" }] },
      { atTick: 2, label: "Cut", operations: [{ op: "removeEdge", from: "app", to: "db" }] },
    ];
    const before = run(shop({ incidents, retries: 2 }), 2);
    const inFlight = totalRate(retriesDue(before.state.edges[1]!));
    expect(inFlight).toBeGreaterThan(100);

    const { metrics, state } = step(before.state);
    // Without the edge the app ends the graph and completes what it serves;
    // the only failures are the lost retries.
    expect(metrics.retryRps).toBe(0);
    expect(metrics.failedRps).toBeCloseTo(inFlight, 6);
    expect(metrics.completedRps).toBeCloseTo(100, 6);
    expect(state.edges).toHaveLength(1);
  });
});

describe("behaviour 4: a cache lowers database load, and a cache failure sends it back", () => {
  it("a higher hit rate gives lower database arrivals", () => {
    const hitRates = [0.3, 0.6, 0.9, 1];
    const arrivals = hitRates.map((cacheHitRate) => dbArrivals(last(run(shop({ cacheHitRate }), 20).metrics)));
    for (let i = 1; i < arrivals.length; i++) expect(arrivals[i]!).toBeLessThan(arrivals[i - 1]!);
    hitRates.forEach((h, i) => expect(arrivals[i]).toBeCloseTo(warmDbArrivals(h), 6));
  });

  it("when the cache goes down, database arrivals go back to the no-cache level in that tick", () => {
    const incidents: Incidents = [
      { atTick: 30, label: "Cache crashes", operations: [{ op: "setHealth", node: "cache", health: "down" }] },
    ];
    const { metrics } = run(shop({ cacheHitRate: 0.9, incidents }), 35);
    const noCache = dbArrivals(last(run(shop(), 35).metrics));
    expect(noCache).toBeCloseTo(NO_CACHE_DB_ARRIVALS, 6);

    expect(dbArrivals(at(metrics, 29))).toBeCloseTo(warmDbArrivals(0.9), 6);
    expect(dbArrivals(at(metrics, 30))).toBeCloseTo(noCache, 6);
    expect(dbArrivals(at(metrics, 34))).toBeCloseTo(noCache, 6);
  });

  it("after the cache recovers, database arrivals fall again gradually as it warms up", () => {
    const incidents: Incidents = [
      { atTick: 30, label: "Cache crashes", operations: [{ op: "setHealth", node: "cache", health: "down" }] },
      { atTick: 40, label: "Cache restarts", operations: [{ op: "setHealth", node: "cache", health: "up" }] },
    ];
    const { metrics } = run(shop({ cacheHitRate: 0.9, incidents }), 120);

    // Back up but empty: tick 40 still sends everything to the db. Then the
    // cache warms by 1/60 per tick (warmupSeconds 60), and the db's arrivals
    // fall in step, reaching the warm level at tick 100.
    for (let tick = 40; tick <= 100; tick++) {
      const warmth = (tick - 40) / 60;
      expect(dbArrivals(at(metrics, tick))).toBeCloseTo(100 - 0.9 * warmth * 0.9 * 90, 6);
    }
    for (let tick = 41; tick <= 100; tick++) {
      expect(dbArrivals(at(metrics, tick))).toBeLessThan(dbArrivals(at(metrics, tick - 1)));
    }
    expect(dbArrivals(at(metrics, 110))).toBeCloseTo(warmDbArrivals(0.9), 6);
  });

  it("choosing addCache really inserts the cache: from the next tick, db arrivals drop as it warms", () => {
    const { metrics } = run(shop(), 80, { 10: [choose("addCache")] });
    expect(at(metrics, 10).nodes.cache).toBeDefined();
    // Cold in the tick it is added: everything still reaches the db.
    expect(dbArrivals(at(metrics, 9))).toBeCloseTo(NO_CACHE_DB_ARRIVALS, 6);
    expect(dbArrivals(at(metrics, 10))).toBeCloseTo(NO_CACHE_DB_ARRIVALS, 6);
    for (let tick = 11; tick <= 70; tick++) {
      expect(dbArrivals(at(metrics, tick))).toBeLessThan(dbArrivals(at(metrics, tick - 1)));
    }
    expect(dbArrivals(at(metrics, 75))).toBeCloseTo(warmDbArrivals(0.9), 6);
  });
});

describe("conservation and determinism with incidents and choices", () => {
  /**
   *   Σ offered = Σ completed + Σ user-facing failed + final total backlog + retries in flight
   *
   * See step.test.ts. Lost retries are inside Σ user-facing failed.
   */
  function expectConserved(metrics: TickMetrics[], final: SimState): void {
    const sum = (f: (m: TickMetrics) => number): number => metrics.reduce((acc, m) => acc + f(m), 0);
    const offered = sum((m) => m.offeredRps.total);
    const completed = sum((m) => m.completedRps);
    const failed = sum((m) => m.failedRps);
    const backlog = Object.values(last(metrics).nodes).reduce((acc, n) => acc + n.backlog, 0);
    const inFlight = final.edges.reduce((acc, e) => acc + totalRate(retriesDue(e)), 0);

    expect(offered).toBeGreaterThan(0);
    expect(Math.abs(offered - (completed + failed + backlog + inFlight)) / offered).toBeLessThan(1e-9);
  }

  // An overloaded shop (600 rps against a 4-core db, about 460 rps) with
  // retries, incidents and every choice. addCache at tick 30 inserts the
  // cache on app -> db while retries are in flight on it.
  const busy = (): SimState =>
    shop({
      dbCores: 4,
      retries: 2,
      users: { pattern: "steady", users: 600 },
      durationTicks: 300,
      incidents: [
        { atTick: 15, label: "Db slows down", operations: [{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }] },
        { atTick: 25, label: "Db recovers", operations: [{ op: "setHealth", node: "db", health: "up" }] },
        { atTick: 90, label: "Db crashes", operations: [{ op: "setHealth", node: "db", health: "down" }] },
        { atTick: 95, label: "Db back", operations: [{ op: "setHealth", node: "db", health: "up" }] },
      ],
    });
  const schedule: Schedule = {
    30: [choose("addCache")],
    50: [{ type: "setTraffic", multiplier: 1.5 }],
    60: [choose("upgradeDatabase")],
    70: [choose("addDatabaseIndex"), choose("addAppServer")],
    80: [choose("addCache")], // rejected: there is already one
  };

  it("requests are conserved over a run with incidents, choices and a cache inserted mid-retry", () => {
    const before = run(busy(), 30, schedule);
    const inFlight = totalRate(retriesDue(before.state.edges.find((e) => e.from === "app" && e.to === "db")!));
    expect(inFlight).toBeGreaterThan(0);

    const after = run(before.state, 120, schedule);
    expect(after.state.appliedChoices).toEqual(["addCache", "upgradeDatabase", "addDatabaseIndex", "addAppServer"]);
    expect(kinds(at(after.metrics, 80).events)).toEqual(["rejected"]);
    expectConserved([...before.metrics, ...after.metrics], after.state);
  });

  it("requests are conserved while reads are shed, switched on and off during an overload with retries", () => {
    const overloaded = shop({ dbCores: 4, retries: 2, users: { pattern: "steady", users: 600 }, durationTicks: 100 });
    const { metrics, state } = run(overloaded, 60, { 10: [choose("shedBrowsing")], 40: [choose("stopShedding")] });
    expect(at(metrics, 10).nodes.lb!.failedRps).toBeGreaterThan(0);
    expect(at(metrics, 40).nodes.lb!.failedRps).toBeCloseTo(0, 6);
    expectConserved(metrics, state);
    // Also part way, while shedding is on.
    const partWay = run(overloaded, 30, { 10: [choose("shedBrowsing")] });
    expectConserved(partWay.metrics, partWay.state);
  });

  it("addCache during an overload with retries causes no failure spike: the retries in flight move to cache -> db", () => {
    // The review's repro: 600 rps against a 4-core db, 3 retries on app -> db.
    // Before insertNode, failedRps went 136.6, 902.5, 0 around tick 30.
    const overloaded = shop({ dbCores: 4, retries: 3, users: { pattern: "steady", users: 600 }, durationTicks: 100 });
    const before = run(overloaded, 30);
    expect(totalRate(retriesDue(before.state.edges[1]!))).toBeGreaterThan(0);

    const after = run(before.state, 10, { 30: [choose("addCache")] });
    const failedBefore = last(before.metrics).failedRps;
    expect(failedBefore).toBeGreaterThan(100);
    expect(at(after.metrics, 30).failedRps).toBeCloseTo(failedBefore, -1);
    expect(at(after.metrics, 31).failedRps).toBeCloseTo(failedBefore, -1);
    // The retries arrive at the db the next tick, over cache -> db.
    expect(at(after.metrics, 31).retryRps).toBeGreaterThan(0);
    // No note about lost retries: nothing was lost.
    expect(kinds(at(after.metrics, 30).events)).toEqual(["choice", "note", "note"]);
    expectConserved([...before.metrics, ...after.metrics], after.state);
  });

  it("known gap: removing a node drops its backlog, and the sum comes up short by exactly that backlog", () => {
    // Documented in step.ts (Accounting): the core cannot read a removed
    // node's queue, so those requests are not counted anywhere.
    const incidents: Incidents = [{ atTick: 20, label: "Db removed", operations: [{ op: "removeNode", node: "db" }] }];
    const overloaded = shop({ dbCores: 4, retries: 2, users: { pattern: "steady", users: 600 }, incidents });
    const { metrics, state } = run(overloaded, 25);
    const droppedBacklog = at(metrics, 19).nodes.db!.backlog;
    expect(droppedBacklog).toBeGreaterThan(0);

    const sum = (f: (m: TickMetrics) => number): number => metrics.reduce((acc, m) => acc + f(m), 0);
    const backlog = Object.values(last(metrics).nodes).reduce((acc, n) => acc + n.backlog, 0);
    const inFlight = state.edges.reduce((acc, e) => acc + totalRate(retriesDue(e)), 0);
    const shortfall =
      sum((m) => m.offeredRps.total) - (sum((m) => m.completedRps) + sum((m) => m.failedRps) + backlog + inFlight);
    expect(shortfall).toBeCloseTo(droppedBacklog, 6);
  });

  it("the same scenario and action schedule give deep-equal metrics", () => {
    const a = run(busy(), 300, schedule);
    const b = run(busy(), 300, schedule);
    expect(a.metrics).toEqual(b.metrics);
    expect(a.state).toEqual(b.state);
  });

  it("the state survives a JSON round trip mid-run", () => {
    const whole = run(busy(), 150, schedule);
    const firstPart = run(busy(), 55, schedule);
    const revived = JSON.parse(JSON.stringify(firstPart.state)) as SimState;
    expect(revived).toEqual(firstPart.state);
    const resumed = run(revived, 95, schedule);
    expect([...firstPart.metrics, ...resumed.metrics]).toEqual(whole.metrics);
  });
});
