// End-to-end metrics at system level (task 8): latency, error rate, cost
// and paths, on a whole online shop.

import { describe, expect, it } from "vitest";

import { getComponentType } from "../components/registry.ts";
import type { ComponentHealth } from "../components/types.ts";
import { loadScenario } from "../scenario/load.ts";
import type { Incident, UserPattern } from "../scenario/schema.ts";
import { step as sessionStep } from "../session.ts";
import { createSimulation } from "./create.ts";
import type { PathMetrics, TickMetrics } from "./metrics.ts";
import type { SimState } from "./state.ts";
import { step as stepWith } from "./step.ts";

const step = (state: SimState): ReturnType<typeof stepWith> => stepWith(state, [], () => undefined);

interface ShopOptions {
  appServers?: number;
  dbCores?: number;
  retries?: number;
  withCache?: boolean;
  users?: UserPattern;
  durationTicks?: number;
  availableChoices?: string[];
  incidents?: Incident[];
  /** Service times per class, in ms. Defaults: app 2 / 4, db 8 / 15. */
  appServiceTimeMs?: { read: number; write: number };
  dbServiceTimeMs?: { read: number; write: number };
}

/** LB -> app -> (cache ->) db, 90% reads. Default load: 100 rps, 4 db cores. */
function shop(options: ShopOptions = {}): SimState {
  const { appServers = 2, dbCores = 4, retries = 0, withCache = false, durationTicks = 200 } = options;
  const users = options.users ?? { pattern: "steady", users: 100 };
  const appServiceTimeMs = options.appServiceTimeMs ?? { read: 2, write: 4 };
  const dbServiceTimeMs = options.dbServiceTimeMs ?? { read: 8, write: 15 };
  const nodes: Array<{ id: string; type: string; config: Record<string, unknown> }> = [
    { id: "lb", type: "loadBalancer", config: {} },
    { id: "app", type: "appServer", config: { servers: appServers, serviceTimeMs: appServiceTimeMs } },
    { id: "db", type: "database", config: { cores: dbCores, serviceTimeMs: dbServiceTimeMs } },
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
    id: "end-to-end-test",
    title: "End-to-end test",
    summary: "An online shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks },
    architecture: { nodes, edges, entry: "lb" },
    load: { users, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: options.incidents ?? [],
    availableChoices: options.availableChoices ?? [],
  });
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

function last(metrics: TickMetrics[]): TickMetrics {
  const final = metrics[metrics.length - 1];
  if (final === undefined) throw new Error("empty run");
  return final;
}

function withHealth(state: SimState, id: string, health: ComponentHealth): SimState {
  return { ...state, nodes: state.nodes.map((n) => (n.id === id ? { ...n, health } : n)) };
}

/** "class: a>b>c", with " (retry k)" for requests that succeeded on retry k. */
const label = (p: PathMetrics): string =>
  `${p.class}: ${p.nodes.join(">")}${p.attempt > 0 ? ` (retry ${p.attempt})` : ""}`;

function path(metrics: TickMetrics, wanted: string): PathMetrics {
  const found = metrics.paths.find((p) => label(p) === wanted);
  if (found === undefined) throw new Error(`no path ${wanted}`);
  return found;
}

const shareSum = (metrics: TickMetrics): number => metrics.paths.reduce((acc, p) => acc + p.shareOfCompleted, 0);

describe("end-to-end: a single path", () => {
  it("without branching, the latency is the sum of the components' own p50s and p99s", () => {
    // Reads and writes cost the same here, so they take the same route and
    // see the same node latencies: the mix is one distribution, and its
    // percentiles are the path's.
    const sameCost = { read: 5, write: 5 };
    const final = last(run(shop({ dbCores: 16, appServiceTimeMs: sameCost, dbServiceTimeMs: sameCost }), 20).metrics);
    expect(final.paths.map((p) => `${p.class}: ${p.nodes.join(">")}`)).toEqual([
      "read: lb>app>db",
      "write: lb>app>db",
    ]);
    const nodes = Object.values(final.nodes);
    const p50 = nodes.reduce((acc, n) => acc + n.p50Ms, 0);
    const p99 = nodes.reduce((acc, n) => acc + n.p99Ms, 0);
    expect(final.latency.p50Ms).toBeCloseTo(p50, 6);
    expect(final.latency.p99Ms).toBeCloseTo(p99, 6);
    expect(path(final, "read: lb>app>db").shareOfCompleted).toBeCloseTo(0.9, 9);
    expect(path(final, "write: lb>app>db").shareOfCompleted).toBeCloseTo(0.1, 9);
  });
});

describe("end-to-end: a cache", () => {
  it("lowers the end-to-end p50 at healthy load: the cache path is fast, the database path slower", () => {
    const plain = last(run(shop(), 50).metrics);
    const cached = last(run(shop({ withCache: true }), 50).metrics);

    expect(plain.errorRate).toBe(0);
    expect(cached.errorRate).toBe(0);
    expect(cached.latency.p50Ms).toBeLessThan(plain.latency.p50Ms);

    const hit = path(cached, "read: lb>app>cache");
    const miss = path(cached, "read: lb>app>cache>db");
    expect(hit.p50Ms).toBeLessThan(miss.p50Ms);
    expect(hit.p99Ms).toBeLessThan(miss.p99Ms);
    // Warm cache, 90% reads: 0.81 of reads, so 0.729 of all requests, are hits.
    expect(hit.shareOfCompleted).toBeCloseTo(0.729, 9);
    expect(miss.shareOfCompleted).toBeCloseTo(0.171, 9);
    expect(path(cached, "write: lb>app>cache>db").shareOfCompleted).toBeCloseTo(0.1, 9);
  });

  it("calibration snapshot: cache vs no cache (re-baseline if the model is tuned)", () => {
    const plain = last(run(shop(), 50).metrics);
    const cached = last(run(shop({ withCache: true }), 50).metrics);
    // No cache. Reads: lb 1 + app 2 + db 8 = 11 ms at the median. Writes:
    // lb 1 + app 4 + db 15 = 20 ms. The 10% of writes make up the tail, so
    // the end-to-end p99 is near the write path's p99 (21.6 ms).
    expect(path(plain, "read: lb>app>db").p50Ms).toBeCloseTo(11, 6);
    expect(path(plain, "write: lb>app>db").p50Ms).toBeCloseTo(20, 6);
    expect(path(plain, "write: lb>app>db").p99Ms).toBeCloseTo(21.64, 2);
    expect(plain.latency.p50Ms).toBeCloseTo(11.05, 2);
    expect(plain.latency.p99Ms).toBeCloseTo(20.68, 2);
    // With a cache the median drops to near the hit path (4 ms), but the
    // p99 barely moves: it is still set by the writes, which all go on to
    // the database and now pass through the cache too (+1 ms, 21 ms).
    expect(path(cached, "read: lb>app>cache").p50Ms).toBeCloseTo(4, 6);
    expect(path(cached, "read: lb>app>cache>db").p50Ms).toBeCloseTo(12, 6);
    expect(path(cached, "write: lb>app>cache>db").p50Ms).toBeCloseTo(21, 6);
    expect(path(cached, "write: lb>app>cache>db").p99Ms).toBeCloseTo(21.96, 2);
    expect(cached.latency.p50Ms).toBeCloseTo(4.11, 2);
    expect(cached.latency.p99Ms).toBeCloseTo(21.4, 2);
  });

  it("a down cache is bypassed: its hit path disappears and every read takes the database path", () => {
    const warm = run(shop({ withCache: true }), 30).state;
    const { metrics } = step(withHealth(warm, "cache", { status: "down", factor: 1 }));
    expect(metrics.paths.map((p) => `${p.class}: ${p.nodes.join(">")}`)).toEqual([
      "read: lb>app>cache>db",
      "write: lb>app>cache>db",
    ]);
    expect(metrics.nodes.cache!.p50Ms).toBe(0);
    expect(shareSum(metrics)).toBeCloseTo(1, 9);
  });

  it("a down database keeps its path, at share 0, and the latency is that of the cache hits", () => {
    const warm = run(shop({ withCache: true }), 30).state;
    const { metrics } = step(withHealth(warm, "db", { status: "down", factor: 1 }));
    expect(path(metrics, "read: lb>app>cache>db").shareOfCompleted).toBe(0);
    expect(path(metrics, "write: lb>app>cache>db").shareOfCompleted).toBe(0);
    expect(path(metrics, "read: lb>app>cache").shareOfCompleted).toBeCloseTo(1, 9);
    expect(metrics.latency.p50Ms).toBeCloseTo(path(metrics, "read: lb>app>cache").p50Ms, 6);
    expect(metrics.errorRate).toBeCloseTo(0.271, 6);
  });
});

describe("end-to-end: a saturated database", () => {
  it.each<[string, UserPattern]>([
    ["a spike", { pattern: "spike", base: 300, peak: 900, atTick: 20, durationTicks: 30 }],
    ["growth", { pattern: "growth", from: 100, to: 1500 }],
  ])("in %s, the p99 rises sharply and so does the error rate", (_, users) => {
    const { metrics } = run(shop({ users, durationTicks: 100 }), 100);
    const before = metrics[10]!;
    const worst = metrics.reduce((a, b) => (b.latency.p99Ms > a.latency.p99Ms ? b : a));

    expect(before.errorRate).toBe(0);
    expect(worst.latency.p99Ms).toBeGreaterThan(20 * before.latency.p99Ms);
    expect(Math.max(...metrics.map((m) => m.errorRate))).toBeGreaterThan(0.2);
  });

  it("everything failing gives error rate 1 and latency 0 (no successful requests to measure)", () => {
    const { metrics } = run(withHealth(shop(), "db", { status: "down", factor: 1 }), 3);
    const final = last(metrics);
    expect(final.completedRps).toBe(0);
    expect(final.errorRate).toBe(1);
    expect(final.latency).toEqual({ p50Ms: 0, p99Ms: 0 });
    expect(final.paths.every((p) => p.shareOfCompleted === 0)).toBe(true);
  });

  it("the error rate is 0 when nothing finished at all", () => {
    const { metrics } = step({ ...shop(), trafficMultiplier: 0 });
    expect(metrics.completedRps).toBe(0);
    expect(metrics.failedRps).toBe(0);
    expect(metrics.errorRate).toBe(0);
  });
});

describe("end-to-end: cost", () => {
  /** Σ of each node's own monthly cost, through the registry. */
  const sumOfNodeCosts = (state: SimState): number =>
    state.nodes.reduce((acc, n) => acc + getComponentType(n.type)!.monthlyCostUsd(n.config), 0);

  it("adds up across nodes", () => {
    for (const state of [shop(), shop({ withCache: true }), shop({ appServers: 5, dbCores: 16 })]) {
      expect(step(state).metrics.monthlyCostUsd).toBeCloseTo(sumOfNodeCosts(state), 9);
    }
    expect(step(shop({ withCache: true })).metrics.monthlyCostUsd).toBeGreaterThan(step(shop()).metrics.monthlyCostUsd);
  });

  it.each(["addAppServer", "upgradeDatabase"])("rises after %s, from the tick of the choice", (choiceId) => {
    const start = shop({ availableChoices: [choiceId] });
    const before = sessionStep(start).metrics.monthlyCostUsd;
    const chosen = sessionStep(start, [{ type: "choose", choiceId }]);
    expect(chosen.metrics.events.map((e) => e.kind)).toContain("choice");
    expect(chosen.metrics.monthlyCostUsd).toBeGreaterThan(before);
    expect(sessionStep(chosen.state).metrics.monthlyCostUsd).toBe(chosen.metrics.monthlyCostUsd);
  });
});

describe("end-to-end: path conservation", () => {
  // Daily waves that overload the database, with a cache and retries; then
  // the database goes down and comes back, and the cache goes down.
  function eventful(): TickMetrics[] {
    const users: UserPattern = { pattern: "dailyPeak", base: 300, peak: 3000, periodTicks: 100 };
    const first = run(shop({ withCache: true, retries: 2, dbCores: 2, users, durationTicks: 400 }), 150);
    const down = run(withHealth(first.state, "db", { status: "down", factor: 1 }), 5);
    const up = run(withHealth(down.state, "db", { status: "up", factor: 1 }), 30);
    const noCache = run(withHealth(up.state, "cache", { status: "down", factor: 1 }), 20);
    return [...first.metrics, ...down.metrics, ...up.metrics, ...noCache.metrics];
  }

  it("the path shares sum to 1 whenever something completed, so the path weights sum to completedRps", () => {
    const metrics = eventful();
    // The run is not trivial: overload, retries and user-facing failures.
    expect(Math.max(...metrics.map((m) => m.retryRps))).toBeGreaterThan(0);
    expect(Math.max(...metrics.map((m) => m.errorRate))).toBeGreaterThan(0);
    for (const m of metrics) {
      if (m.completedRps > 0) expect(Math.abs(shareSum(m) - 1)).toBeLessThan(1e-9);
      else expect(shareSum(m)).toBe(0);
      for (const p of m.paths) {
        expect(p.shareOfCompleted).toBeGreaterThanOrEqual(0);
        expect(p.p99Ms).toBeGreaterThanOrEqual(p.p50Ms);
      }
      expect(m.latency.p99Ms).toBeGreaterThanOrEqual(m.latency.p50Ms);
    }
  });

  it("lists the paths in a fixed order: reads first, then by the end node's topological position, then edge order", () => {
    const final = last(run(shop({ withCache: true }), 5).metrics);
    expect(final.paths.map((p) => `${p.class}: ${p.nodes.join(">")}`)).toEqual([
      "read: lb>app>cache",
      "read: lb>app>cache>db",
      "write: lb>app>cache>db",
    ]);
  });
});

describe("end-to-end: retried requests", () => {
  // The database is down for ticks 20 and 21, on an edge with 2 retries.
  const outage: Incident[] = [
    { atTick: 20, label: "Database crashes", operations: [{ op: "setHealth", node: "db", health: "down" }] },
    { atTick: 22, label: "Database recovers", operations: [{ op: "setHealth", node: "db", health: "up" }] },
  ];
  const retriedShare = (m: TickMetrics): number =>
    m.paths.filter((p) => p.attempt > 0).reduce((acc, p) => acc + p.shareOfCompleted, 0);

  it("include one tick per retry: p99 ≥ 1000 ms whenever more than 1% of completions are retries", () => {
    const { metrics } = run(shop({ retries: 2, incidents: outage }), 30);

    const recovering = metrics.filter((m) => retriedShare(m) > 0.01);
    expect(recovering.map((m) => m.tick)).toEqual([22]);
    for (const m of recovering) {
      expect(m.latency.p99Ms).toBeGreaterThanOrEqual(1000);
      expect(Math.abs(shareSum(m) - 1)).toBeLessThan(1e-9);
    }
    // Tick 22: the first retries of tick 21's failures and the second
    // retries of tick 20's arrive along with new traffic, and all succeed.
    const tick22 = recovering[0]!;
    expect(path(tick22, "read: lb>app>db (retry 1)").p50Ms).toBeCloseTo(path(tick22, "read: lb>app>db").p50Ms + 1000, 6);
    expect(path(tick22, "read: lb>app>db (retry 2)").p50Ms).toBeCloseTo(path(tick22, "read: lb>app>db").p50Ms + 2000, 6);
    expect(retriedShare(tick22)).toBeCloseTo(2 / 3, 6);
    // Two thirds of completions waited 1 or 2 ticks: the median is over 1 s.
    expect(tick22.latency.p50Ms).toBeGreaterThan(1000);
    expect(tick22.latency.p99Ms).toBeGreaterThan(2000);
  });

  it("show an outage hidden by retries through pendingRetryRps, not errorRate", () => {
    const { metrics } = run(shop({ retries: 2, incidents: outage }), 30);
    const tick20 = metrics[20]!;
    // Nothing completes and nothing has failed for good yet: every failure
    // waits to be retried, so errorRate alone would look healthy.
    expect(tick20.completedRps).toBe(0);
    expect(tick20.failedRps).toBe(0);
    expect(tick20.errorRate).toBe(0);
    expect(tick20.pendingRetryRps).toBeCloseTo(tick20.offeredRps.total, 6);
    expect(metrics[19]!.pendingRetryRps).toBe(0);
  });

  it("without retries the same outage leaves the latency at its usual level", () => {
    const { metrics } = run(shop({ incidents: outage }), 30);
    expect(metrics.every((m) => retriedShare(m) === 0)).toBe(true);
    expect(metrics[22]!.latency.p99Ms).toBeLessThan(100);
  });
});
