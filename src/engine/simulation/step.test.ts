import { describe, expect, it } from "vitest";

import { totalRate } from "../components/rates.ts";
import type { ComponentHealth } from "../components/types.ts";
import { loadScenario } from "../scenario/load.ts";
import type { UserPattern } from "../scenario/schema.ts";
import { createSimulation } from "./create.ts";
import type { TickMetrics } from "./metrics.ts";
import { retriesDue } from "./retries.ts";
import type { SimState } from "./state.ts";
import { step as stepWith } from "./step.ts";

/** These tests make no choices, so the core gets a lookup that knows none. */
const step = (state: SimState): ReturnType<typeof stepWith> => stepWith(state, [], () => undefined);

// Capacities in the shop below, with 90% reads:
// - app: mean service time 0.9·2 + 0.1·4 = 2.2 ms, so 2 servers ≈ 909 rps.
// - db:  mean service time 0.9·8 + 0.1·15 = 8.7 ms, so 2 cores ≈ 230 rps,
//        16 cores ≈ 1,839 rps.
const DB_CAPACITY_2_CORES = 2 / 0.0087;

interface ShopOptions {
  appServers?: number;
  dbCores?: number;
  /** How much of a timed-out query's work the db still does. */
  abandonedWorkShare?: number;
  dbTimeoutMs?: number;
  /** Retries on the edge into the db (app -> db, or cache -> db). */
  retries?: number;
  /** Put a cache between app and db. */
  withCache?: boolean;
  users?: UserPattern;
  durationTicks?: number;
}

/** A loaded online shop: LB -> app -> (cache ->) db. Default load: 600 rps, 90% reads. */
function shop(options: ShopOptions = {}): SimState {
  const { appServers = 2, dbCores = 2, retries = 0, withCache = false, durationTicks = 200 } = options;
  const { abandonedWorkShare = 0, dbTimeoutMs = 5_000 } = options; // the db's defaults
  const users = options.users ?? { pattern: "steady", users: 600 };
  const nodes: Array<{ id: string; type: string; config: Record<string, unknown> }> = [
    { id: "lb", type: "loadBalancer", config: {} },
    { id: "app", type: "appServer", config: { servers: appServers, serviceTimeMs: { read: 2, write: 4 } } },
    {
      id: "db",
      type: "database",
      config: { cores: dbCores, serviceTimeMs: { read: 8, write: 15 }, timeoutMs: dbTimeoutMs, abandonedWorkShare },
    },
  ];
  const edges: Array<{ from: string; to: string; retries?: number }> = [{ from: "lb", to: "app" }];
  if (withCache) {
    nodes.push({ id: "cache", type: "cache", config: {} });
    edges.push({ from: "app", to: "cache" }, { from: "cache", to: "db", retries });
  } else {
    edges.push({ from: "app", to: "db", retries });
  }

  const loaded = loadScenario({
    formatVersion: 1,
    id: "step-test",
    title: "Step test",
    summary: "An online shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks },
    architecture: { nodes, edges, entry: "lb" },
    load: { users, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [],
    availableChoices: [],
  });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const created = createSimulation(loaded.scenario);
  if (!created.ok) throw new Error(JSON.stringify(created.errors));
  return created.state;
}

/** Runs `ticks` ticks and returns every tick's metrics and the final state. */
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

/** The metrics of the last tick of a run. */
function last(metrics: TickMetrics[]): TickMetrics {
  const final = metrics[metrics.length - 1];
  if (final === undefined) throw new Error("empty run");
  return final;
}

/** A node's metrics in a tick. */
function node(metrics: TickMetrics, id: string) {
  const found = metrics.nodes[id];
  if (found === undefined) throw new Error(`no metrics for node ${id}`);
  return found;
}

/** The state with one node's health replaced (incidents do this in task 7). */
function withHealth(state: SimState, id: string, health: ComponentHealth): SimState {
  return { ...state, nodes: state.nodes.map((n) => (n.id === id ? { ...n, health } : n)) };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("step: basics", () => {
  it("advances the tick and reports the offered load", () => {
    const { metrics, state } = run(shop(), 3);
    expect(metrics.map((m) => m.tick)).toEqual([0, 1, 2]);
    expect(state.tick).toBe(3);
    const first = metrics[0]!;
    expect(first.offeredRps.total).toBeCloseTo(600, 9);
    expect(first.offeredRps.read).toBeCloseTo(540, 9);
    expect(first.offeredRps.write).toBeCloseTo(60, 9);
  });

  it("applies the traffic multiplier to the offered load", () => {
    const { metrics } = step({ ...shop(), trafficMultiplier: 2.5 });
    expect(metrics.offeredRps.total).toBeCloseTo(1500, 9);
    expect(node(metrics, "lb").arrivalsRps).toBeCloseTo(1500, 9);
  });

  it("passes traffic down the chain and completes it at the end when there is spare capacity", () => {
    const final = last(run(shop({ dbCores: 16 }), 20).metrics);
    expect(node(final, "app").arrivalsRps).toBeCloseTo(600, 6);
    expect(node(final, "db").arrivalsRps).toBeCloseTo(600, 6);
    expect(final.completedRps).toBeCloseTo(600, 6);
    expect(final.failedRps).toBeCloseTo(0, 6);
    expect(final.retryRps).toBe(0);
  });

  it("never mutates its input", () => {
    const state = deepFreeze(shop({ retries: 2, withCache: true }));
    const before = JSON.stringify(state);
    let current = state;
    for (let i = 0; i < 20; i++) current = deepFreeze(step(current).state);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("splits forwarded traffic equally over the outgoing edges", () => {
    // lb -> app and lb -> cache: each gets half.
    const base = shop({ withCache: true, dbCores: 16 });
    const edges = [
      { from: "lb", to: "app", retries: 0, retriesInFlight: [] },
      { from: "lb", to: "cache", retries: 0, retriesInFlight: [] },
      { from: "app", to: "db", retries: 0, retriesInFlight: [] },
      { from: "cache", to: "db", retries: 0, retriesInFlight: [] },
    ];
    const { metrics } = step({ ...base, edges });
    expect(node(metrics, "app").arrivalsRps).toBeCloseTo(300, 6);
    expect(node(metrics, "cache").arrivalsRps).toBeCloseTo(300, 6);
  });

  it("counts traffic forwarded by a node with no outgoing edges as completed there", () => {
    // The app server forwards everything it serves; here it ends the graph.
    const base = shop();
    const state: SimState = {
      ...base,
      nodes: base.nodes.filter((n) => n.id !== "db"),
      edges: base.edges.filter((e) => e.to !== "db"),
    };
    const final = last(run(state, 10).metrics);
    expect(node(final, "app").forwardedRps).toBeCloseTo(600, 6);
    expect(final.completedRps).toBeCloseTo(600, 6);
  });

  it("the shipped components that end a graph never forward anything", () => {
    for (const withCache of [false, true]) {
      const start = shop({ withCache, retries: 1 });
      const leaves = start.nodes.filter((n) => !start.edges.some((e) => e.from === n.id)).map((n) => n.id);
      expect(leaves).toEqual(["db"]);
      // Overloaded, then down.
      const overloaded = run(start, 50);
      const down = run(withHealth(overloaded.state, "db", { status: "down", factor: 1 }), 5);
      for (const tick of [...overloaded.metrics, ...down.metrics]) {
        for (const id of leaves) expect(node(tick, id).forwardedRps).toBe(0);
      }
    }
  });
});

describe("step: the graph is derived from nodes and edges every tick", () => {
  it("does not depend on the order in which nodes are declared", () => {
    const base = shop({ retries: 2 });
    const reversed: SimState = { ...base, nodes: [...base.nodes].reverse() };
    const a = run(base, 40).metrics;
    const b = run(reversed, 40).metrics;
    expect(b).toEqual(a);
  });

  it("follows a changed graph straight away, losing no traffic", () => {
    // Overload the db with retries, then remove the db and its edge (as an
    // operation will in task 7). From the next tick on, the app ends the
    // graph and everything it serves is completed; nothing is retried.
    const overloaded = run(shop({ retries: 3 }), 30).state;
    const withoutDb: SimState = {
      ...overloaded,
      nodes: overloaded.nodes.filter((n) => n.id !== "db"),
      edges: overloaded.edges.filter((e) => e.to !== "db"),
    };
    const final = last(run(withoutDb, 5).metrics);
    expect(final.retryRps).toBe(0);
    expect(final.completedRps).toBeCloseTo(600, 6);
    expect(final.failedRps).toBeCloseTo(0, 6);
  });

  it.each<[string, (state: SimState) => SimState, RegExp]>([
    [
      "an edge to a node that does not exist",
      (s) => ({ ...s, nodes: s.nodes.filter((n) => n.id !== "db") }),
      /corrupt simulation state: edge app -> db names a node that does not exist/,
    ],
    [
      "an edge from a node that does not exist",
      (s) => ({ ...s, edges: [...s.edges, { from: "ghost", to: "db", retries: 0, retriesInFlight: [] }] }),
      /corrupt simulation state: edge ghost -> db names a node that does not exist/,
    ],
    [
      "a cycle",
      (s) => ({ ...s, edges: [...s.edges, { from: "db", to: "lb", retries: 0, retriesInFlight: [] }] }),
      /corrupt simulation state: the edges form a cycle/,
    ],
    [
      "two nodes with the same id",
      (s) => ({ ...s, nodes: [...s.nodes, s.nodes[0]!] }),
      /corrupt simulation state: two nodes have the id "lb"/,
    ],
    [
      "a missing entry node",
      (s) => ({ ...s, entry: "ghost" }),
      /corrupt simulation state: the entry node "ghost" does not exist/,
    ],
  ])("throws a clear error on %s", (_, corrupt, message) => {
    expect(() => step(corrupt(shop()))).toThrow(message);
  });
});

describe("step: behaviour 3, a saturated database caps throughput", () => {
  it("adding app servers does not raise throughput when the database is the bottleneck", () => {
    const withTwo = last(run(shop({ appServers: 2 }), 100).metrics);
    const withEight = last(run(shop({ appServers: 8 }), 100).metrics);

    expect(Math.abs(withEight.completedRps - withTwo.completedRps) / withTwo.completedRps).toBeLessThan(0.02);
    for (const final of [withTwo, withEight]) {
      // The database serves its full capacity and is over 100% utilised.
      expect(node(final, "db").servedRps / DB_CAPACITY_2_CORES).toBeGreaterThan(0.99);
      expect(node(final, "db").utilisation).toBeGreaterThan(1);
      expect(final.completedRps).toBeCloseTo(DB_CAPACITY_2_CORES, 0);
    }
  });
});

describe("step: behaviour 6, retries add load to a failing component", () => {
  // By default timed-out work never occupies a server (ADR 0002 item 7), so a
  // retry is a free second chance at idle capacity. Here retries therefore
  // never lower goodput; their costs are extra load, slower recovery and
  // higher latency. With wasted work they can cause a retry storm: see the
  // next group.

  it("retries add load but not capacity", () => {
    const without = last(run(shop({ retries: 0 }), 100).metrics);
    const withRetries = last(run(shop({ retries: 2 }), 100).metrics);

    expect(withRetries.offeredRps).toEqual(without.offeredRps);
    expect(withRetries.retryRps).toBeGreaterThan(0);
    expect(node(withRetries, "db").arrivalsRps).toBeGreaterThan(1.5 * node(without, "db").arrivalsRps);
    // Throughput stays at the database's limit, and in a steady overload the
    // same amount fails for good either way.
    expect(withRetries.completedRps).toBeCloseTo(without.completedRps, 6);
    expect(withRetries.failedRps).toBeCloseTo(without.failedRps, 6);
  });

  it("in a spike, retries raise load, slow the recovery and delay the first user-facing failure", () => {
    // 300 rps, a spike to 900 rps during ticks 20 to 49, then 300 again.
    // A 4-core db serves about 460 rps.
    const users: UserPattern = { pattern: "spike", base: 300, peak: 900, atTick: 20, durationTicks: 30 };
    const spike = (retries: number) => run(shop({ dbCores: 4, retries, users }), 120).metrics;
    const without = spike(0);
    const withRetries = spike(3);

    const totalDbArrivals = (ms: TickMetrics[]): number => ms.reduce((acc, m) => acc + node(m, "db").arrivalsRps, 0);
    const firstUserFailure = (ms: TickMetrics[]): number => ms.findIndex((m) => m.failedRps > 1e-6);
    // The first tick after the spike at which the db's queue is empty.
    const drained = (ms: TickMetrics[]): number => ms.findIndex((m) => m.tick >= 50 && node(m, "db").backlog < 1e-6);

    // Much more load at the db: the same user traffic plus the retries.
    expect(totalDbArrivals(without)).toBeCloseTo(54_000, 6);
    expect(totalDbArrivals(withRetries)).toBeGreaterThan(1.5 * totalDbArrivals(without));
    // Anchors first: both runs must actually drain after the spike and see
    // user-facing failures during it (findIndex returns -1 otherwise).
    for (const ms of [without, withRetries]) {
      expect(drained(ms)).toBeGreaterThanOrEqual(50);
      expect(firstUserFailure(ms)).toBeGreaterThanOrEqual(20);
    }
    // The backlog takes longer to drain after the spike...
    expect(drained(withRetries)).toBeGreaterThanOrEqual(drained(without) + 2);
    // ...so latency at the db stays higher during the recovery...
    const p99At55 = (ms: TickMetrics[]): number => node(ms[55]!, "db").p99Ms;
    expect(p99At55(withRetries)).toBeGreaterThan(1.3 * p99At55(without));
    // ...and retries hide the first failures from users for a few ticks.
    expect(firstUserFailure(withRetries)).toBeGreaterThan(firstUserFailure(without));
  });

  it("calibration snapshot: spike numbers (re-baseline if the model is tuned)", () => {
    // Exact values from the current model, recorded to make calibration changes
    // visible. A failure here means "re-baseline", not "behaviour broke"; the
    // behaviour itself is asserted relationally in the test above.
    const users: UserPattern = { pattern: "spike", base: 300, peak: 900, atTick: 20, durationTicks: 30 };
    const spike = (retries: number) => run(shop({ dbCores: 4, retries, users }), 120).metrics;
    const drained = (ms: TickMetrics[]): number => ms.findIndex((m) => m.tick >= 50 && node(m, "db").backlog < 1e-6);
    const firstUserFailure = (ms: TickMetrics[]): number => ms.findIndex((m) => m.failedRps > 1e-6);
    const [without, withRetries] = [spike(0), spike(3)];
    expect([drained(without), drained(withRetries)]).toEqual([64, 69]);
    expect([firstUserFailure(without), firstUserFailure(withRetries)]).toEqual([25, 28]);
    expect(node(without[55]!, "db").p99Ms).toBeCloseTo(2937, -1);
    expect(node(withRetries[55]!, "db").p99Ms).toBeCloseTo(4784, -1);
  });

  it("retries add nothing when the database is healthy and has spare capacity", () => {
    const without = last(run(shop({ dbCores: 16, retries: 0 }), 100).metrics);
    const withRetries = last(run(shop({ dbCores: 16, retries: 2 }), 100).metrics);

    expect(withRetries.retryRps).toBeLessThan(1e-9);
    expect(node(withRetries, "db").arrivalsRps).toBeCloseTo(node(without, "db").arrivalsRps, 9);
  });

  it("retries arrive one tick after the failure", () => {
    // Tick 0: the database is down, everything fails. Tick 1: those failures come back as retries.
    const down = withHealth(shop({ dbCores: 16, retries: 1 }), "db", { status: "down", factor: 1 });
    const first = step(down);
    expect(first.metrics.retryRps).toBe(0);
    expect(totalRate(retriesDue(first.state.edges[1]!))).toBeCloseTo(600, 6);
    const second = step(first.state);
    expect(second.metrics.retryRps).toBeCloseTo(600, 6);
    expect(node(second.metrics, "db").arrivalsRps).toBeCloseTo(1200, 6);
  });

  it("failures of the last attempt are user-facing", () => {
    // retries = 1, db down: attempt 0 fails (retried), attempt 1 fails (final).
    const down = withHealth(shop({ dbCores: 16, retries: 1 }), "db", { status: "down", factor: 1 });
    const { metrics } = run(down, 3);
    expect(metrics[0]!.failedRps).toBeCloseTo(0, 6);
    expect(metrics[1]!.failedRps).toBeCloseTo(600, 6);
    expect(metrics[2]!.failedRps).toBeCloseTo(600, 6);
  });
});

describe("step: retry storm (metastable failure)", () => {
  // A 4-core db (about 460 rps) at 80% load runs at half speed during ticks
  // 20 to 39, then at full speed again. Without retries 80% always fits. With
  // 3 retries, failing requests arrive up to 4 times: up to 320% of capacity.
  //
  // The timeout is 1 s. It decides how much the queue can hold (H, ADR 0002
  // item 7): with the default 5 s, the queue of a db back at full speed has
  // room for the whole wave of retries. Then nothing fails, so nothing is
  // retried, and the storm ends (the last test).
  const LOAD = 0.8 * 2 * DB_CAPACITY_2_CORES;
  const SLOW_FROM = 20;
  const HEALTHY_AGAIN = 40;
  const TICKS = 300;

  interface SlowdownOptions {
    retries: number;
    abandonedWorkShare: number;
    dbTimeoutMs?: number;
    slowed?: boolean;
  }

  function slowdown(options: SlowdownOptions): TickMetrics[] {
    const users: UserPattern = { pattern: "steady", users: LOAD };
    const start = shop({ dbTimeoutMs: 1_000, ...options, dbCores: 4, users, durationTicks: TICKS });
    const before = run(start, SLOW_FROM);
    const factor = options.slowed === false ? 1 : 0.5;
    const slow = run(withHealth(before.state, "db", { status: "degraded", factor }), HEALTHY_AGAIN - SLOW_FROM);
    const after = run(withHealth(slow.state, "db", { status: "up", factor: 1 }), TICKS - HEALTHY_AGAIN);
    return [...before.metrics, ...slow.metrics, ...after.metrics];
  }

  it("with retries and wasted work, the outage outlives its cause", () => {
    const metrics = slowdown({ retries: 3, abandonedWorkShare: 0.5 });
    const final = last(metrics);
    expect(metrics[SLOW_FROM - 1]!.errorRate).toBeLessThan(1e-6);
    // 260 ticks after the db got its full speed back, nothing works: the db
    // spends all of it on requests nobody is waiting for.
    expect(node(final, "db").health.status).toBe("up");
    expect(final.errorRate).toBeGreaterThan(0.99);
    expect(node(final, "db").wastedShare).toBeCloseTo(1, 6);
    // User traffic never changed; the retries keep the db overloaded.
    expect(final.offeredRps.total).toBeCloseTo(LOAD, 6);
    expect(node(final, "db").utilisation).toBeCloseTo(4 * 0.8, 6);
  });

  it.each([
    ["without retries", { retries: 0, abandonedWorkShare: 0.5 }],
    ["when timed-out work is free", { retries: 3, abandonedWorkShare: 0 }],
  ])("%s, the same slowdown hurts but recovers by itself", (_, options) => {
    const metrics = slowdown(options);
    expect(Math.max(...metrics.map((m) => m.errorRate))).toBeGreaterThan(0.1);
    const final = last(metrics);
    expect(final.errorRate).toBeLessThan(1e-6);
    expect(final.completedRps).toBeCloseTo(LOAD, 3);
    expect(node(final, "db").backlog).toBeLessThan(1e-6);
  });

  it("does not start by itself: without the slowdown, the same system stays healthy", () => {
    const metrics = slowdown({ retries: 3, abandonedWorkShare: 0.5, slowed: false });
    expect(Math.max(...metrics.map((m) => m.errorRate))).toBeLessThan(1e-6);
  });

  it("reports wastedShare only on a node that wastes work, and only while it does", () => {
    const storm = slowdown({ retries: 3, abandonedWorkShare: 0.5 });
    expect(node(storm[SLOW_FROM - 1]!, "db")).not.toHaveProperty("wastedShare");
    expect(node(last(storm), "db")).toHaveProperty("wastedShare");
    expect(node(last(storm), "app")).not.toHaveProperty("wastedShare");
    for (const tick of slowdown({ retries: 3, abandonedWorkShare: 0 })) {
      expect(node(tick, "db")).not.toHaveProperty("wastedShare");
    }
  });

  it("ends with the slowdown when a long timeout gives the queue room for every retry", () => {
    const metrics = slowdown({ retries: 3, abandonedWorkShare: 0.5, dbTimeoutMs: 5_000 });
    expect(metrics[HEALTHY_AGAIN - 1]!.errorRate).toBeGreaterThan(0.99);
    expect(last(metrics).errorRate).toBeLessThan(1e-6);
  });
});

describe("step: behaviour 7, determinism", () => {
  // A busy run: daily waves that overload the database, a cache and retries.
  const busy = (): SimState =>
    shop({
      withCache: true,
      retries: 2,
      users: { pattern: "dailyPeak", base: 300, peak: 3000, periodTicks: 200 },
      durationTicks: 1000,
    });

  it("the same scenario gives deep-equal metrics over 1,000 ticks", () => {
    const a = run(busy(), 1000);
    const b = run(busy(), 1000);
    expect(a.metrics).toEqual(b.metrics);
    expect(a.state).toEqual(b.state);
    // The run is not trivial: the database was overloaded and retries happened.
    expect(Math.max(...a.metrics.map((m) => node(m, "db").utilisation))).toBeGreaterThan(1);
    expect(Math.max(...a.metrics.map((m) => m.retryRps))).toBeGreaterThan(0);
    // The end-to-end fields (task 8) are part of the comparison, and vary.
    expect(new Set(a.metrics.map((m) => m.latency.p99Ms)).size).toBeGreaterThan(100);
    expect(Math.max(...a.metrics.map((m) => m.errorRate))).toBeGreaterThan(0);
    expect(a.metrics.every((m) => m.paths.length > 0 && m.monthlyCostUsd > 0)).toBe(true);
  });

  it("stringifying and parsing the state mid-run, then carrying on, gives the same metrics", () => {
    const whole = run(busy(), 1000);
    const firstHalf = run(busy(), 500);
    const resumed = run(JSON.parse(JSON.stringify(firstHalf.state)) as SimState, 500);
    expect([...firstHalf.metrics, ...resumed.metrics]).toEqual(whole.metrics);
  });
});

describe("step: conservation over a run", () => {
  /**
   * Every offered request ends up completed, failed for good, still queued
   * somewhere, or as a retry still on its way:
   *
   *   Σ offered = Σ completed + Σ user-facing failed + Δ total backlog + retries in flight
   *
   * (tickSeconds is 1, so rates per tick are request counts). The run
   * starts with empty queues and nothing in flight.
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

  /** A spike, then the database slows down, goes down, and comes back. */
  function eventfulRun(options: ShopOptions): { metrics: TickMetrics[]; state: SimState } {
    const start = shop({
      ...options,
      dbCores: 4,
      users: { pattern: "spike", base: 300, peak: 1500, atTick: 20, durationTicks: 30 },
    });
    const phases: Array<[ComponentHealth, number]> = [
      [{ status: "up", factor: 1 }, 60],
      [{ status: "degraded", factor: 0.3 }, 20],
      [{ status: "down", factor: 1 }, 5],
      [{ status: "up", factor: 1 }, 40],
    ];
    const metrics: TickMetrics[] = [];
    let state = start;
    for (const [health, ticks] of phases) {
      const phase = run(withHealth(state, "db", health), ticks);
      metrics.push(...phase.metrics);
      state = phase.state;
    }
    return { metrics, state };
  }

  it.each([
    ["without retries", { retries: 0 }],
    ["with retries", { retries: 3 }],
    ["with a cache and retries", { retries: 2, withCache: true }],
    ["with retries and wasted work", { retries: 3, abandonedWorkShare: 0.5 }],
  ])("holds %s", (_, options) => {
    const { metrics, state } = eventfulRun(options);
    expectConserved(metrics, state);
  });

  it("holds when a node goes down with a large queue built mostly from retries, and retries part of that queue", () => {
    // A steady overload with 3 retries fills the db's queue, mostly with
    // retry traffic. Then the db goes down: this tick, far more fails than
    // arrived (the whole queue fails too).
    const users: UserPattern = { pattern: "steady", users: 900 };
    const overloaded = run(shop({ dbCores: 4, retries: 3, users }), 60);
    const before = last(overloaded.metrics);
    const queued = node(before, "db").backlog;
    expect(before.retryRps / node(before, "db").arrivalsRps).toBeGreaterThan(0.5);
    expect(queued).toBeGreaterThan(0.5 * node(before, "db").arrivalsRps);

    const downState = withHealth(overloaded.state, "db", { status: "down", factor: 1 });
    const edgeIntoDb = downState.edges.findIndex((e) => e.to === "db");
    const lastAttemptArriving = totalRate(downState.edges[edgeIntoDb]!.retriesInFlight[2]!);
    const first = step(downState);
    const onset = first.metrics;
    const db = node(onset, "db");
    expect(db.failedRps).toBeCloseTo(db.arrivalsRps + queued, 6);

    // Every stream that may still retry (attempts 0 to 2) gets more retries
    // than it delivered this tick: part of the failed queue is retried
    // instead of all of it becoming user-facing.
    const retried = totalRate(retriesDue(first.state.edges[edgeIntoDb]!));
    const retriable = db.arrivalsRps - lastAttemptArriving;
    expect(retried).toBeGreaterThan(retriable);
    expect(onset.failedRps).toBeCloseTo(db.failedRps - retried, 6);
    expect(onset.failedRps).toBeLessThan(db.failedRps - retriable);

    const after = run(first.state, 10);
    expectConserved([...overloaded.metrics, onset, ...after.metrics], after.state);
  });

  it("holds when stopped with a backlog and retries in flight", () => {
    const { metrics, state } = run(shop({ retries: 2 }), 30);
    expect(last(metrics).nodes.db!.backlog).toBeGreaterThan(0);
    expect(state.edges.some((e) => totalRate(retriesDue(e)) > 0)).toBe(true);
    expectConserved(metrics, state);
  });
});

describe("step: scenario level", () => {
  it("a cache between app and database lowers database arrivals", () => {
    const users: UserPattern = { pattern: "steady", users: 100 };
    const plain = last(run(shop({ dbCores: 4, users }), 50).metrics);
    const cached = last(run(shop({ dbCores: 4, users, withCache: true }), 50).metrics);

    expect(node(plain, "db").arrivalsRps).toBeCloseTo(100, 6);
    // Warm cache, 90% reads: hit rate 0.9 × (1 − 0.1) = 0.81 of reads end at the cache.
    expect(node(cached, "db").arrivalsRps).toBeCloseTo(100 - 0.81 * 90, 6);
    expect(cached.completedRps).toBeCloseTo(plain.completedRps, 6);
  });
});

/**
 * Checks that the edge metrics account for every node's arrivals: the sum of
 * the first attempts and retries on its incoming edges, plus the user traffic
 * at the entry.
 */
function expectEdgeFlowsAddUp(metrics: TickMetrics, entry: string): void {
  const fromEdges = new Map<string, number>();
  for (const edge of metrics.edges) {
    fromEdges.set(edge.to, (fromEdges.get(edge.to) ?? 0) + edge.firstAttemptRps + edge.retryRps);
  }
  for (const [id, nodeMetrics] of Object.entries(metrics.nodes)) {
    const expected = (fromEdges.get(id) ?? 0) + (id === entry ? metrics.offeredRps.total : 0);
    const tolerance = 1e-9 * Math.max(1, expected);
    expect(Math.abs(nodeMetrics.arrivalsRps - expected), `tick ${metrics.tick}, node ${id}`).toBeLessThanOrEqual(
      tolerance,
    );
  }
}

describe("step: edge metrics", () => {
  it("lists every edge in the state's order, with its first attempts and retries", () => {
    const state = shop({ retries: 2, withCache: true });
    const { metrics } = step(state);
    expect(metrics.edges.map((e) => `${e.from}->${e.to}`)).toEqual(state.edges.map((e) => `${e.from}->${e.to}`));
    expect(metrics.edges[0]?.firstAttemptRps).toBeCloseTo(600, 6);
    expect(metrics.edges.every((e) => e.retryRps === 0)).toBe(true);
  });

  it("gives each outgoing edge an equal share of what the node forwarded", () => {
    const base = shop({ withCache: true, dbCores: 16 });
    const edges = [
      { from: "lb", to: "app", retries: 0, retriesInFlight: [] },
      { from: "lb", to: "cache", retries: 0, retriesInFlight: [] },
      { from: "app", to: "db", retries: 0, retriesInFlight: [] },
      { from: "cache", to: "db", retries: 0, retriesInFlight: [] },
    ];
    const { metrics } = step({ ...base, edges });
    expect(metrics.edges[0]?.firstAttemptRps).toBeCloseTo(300, 6);
    expect(metrics.edges[1]?.firstAttemptRps).toBeCloseTo(300, 6);
    expectEdgeFlowsAddUp(metrics, base.entry);
  });

  it("reports the retries that reached the target over each edge, the tick after the failure", () => {
    // 600 rps into a 2-core db (about 230 rps) with 2 retries: it fails, so retries arrive.
    const { metrics } = run(shop({ retries: 2 }), 30);
    const final = last(metrics);
    const appToDb = final.edges.find((e) => e.from === "app" && e.to === "db");
    expect(appToDb?.retryRps).toBeGreaterThan(0);
    expect(appToDb?.retryRps).toBeCloseTo(final.retryRps, 9);
    for (const tick of metrics) expectEdgeFlowsAddUp(tick, "lb");
  });

  it("adds up to every node's arrivals when a cache goes down in front of a db with retries", () => {
    const { metrics: warm, state } = run(shop({ retries: 2, withCache: true }), 20);
    const { metrics: outage } = run(withHealth(state, "cache", { status: "down", factor: 0 }), 30);
    for (const tick of [...warm, ...outage]) expectEdgeFlowsAddUp(tick, "lb");
    const cacheToDb = last(outage).edges.find((e) => e.from === "cache" && e.to === "db");
    expect(cacheToDb?.retryRps).toBeGreaterThan(0);
  });
});
