import { describe, expect, it } from "vitest";

import { loadBalancer, LoadBalancerConfigSchema, type LoadBalancerConfig } from "./loadBalancer.ts";
import type { ComponentHealth, Rates } from "./types.ts";

const UP: ComponentHealth = { status: "up", factor: 1 };
const DOWN: ComponentHealth = { status: "down", factor: 1 };
const config = LoadBalancerConfigSchema.parse({});

function step(arrivals: Rates, health: ComponentHealth = UP, cfg: LoadBalancerConfig = config) {
  return loadBalancer.step({
    config: cfg,
    state: loadBalancer.initialState(cfg),
    health,
    arrivals,
    tickSeconds: 1,
  });
}

describe("loadBalancer", () => {
  it("passes everything through with its fixed latency", () => {
    const result = step({ read: 900, write: 100 });
    expect(result.served.read).toBeCloseTo(900, 6);
    expect(result.served.write).toBeCloseTo(100, 6);
    expect(result.forwarded).toEqual(result.served);
    expect(result.failed.read + result.failed.write).toBeCloseTo(0, 9);
    for (const c of ["read", "write"] as const) {
      expect(result.latency[c].p50Ms).toBeCloseTo(1, 3);
      expect(result.latency[c].p99Ms).toBeCloseTo(1, 3);
    }
  });

  it("keeps the read/write split", () => {
    const result = step({ read: 300, write: 700 });
    expect(result.forwarded.read / (result.forwarded.read + result.forwarded.write)).toBeCloseTo(0.3, 9);
  });

  it("saturates above maxRps", () => {
    const small = LoadBalancerConfigSchema.parse({ maxRps: 1000, timeoutMs: 100 });
    const result = step({ read: 3000, write: 0 }, UP, small);
    expect(result.utilisation).toBeCloseTo(3, 6);
    expect(result.served.read).toBeLessThanOrEqual(1000 + 1e-6);
    expect(result.failed.read).toBeGreaterThan(0);
  });

  it("keeps latency within the timeout, fixed latency included, when overloaded", () => {
    const small = LoadBalancerConfigSchema.parse({ latencyMs: 50, maxRps: 1000, timeoutMs: 100 });
    let state = loadBalancer.initialState(small);
    for (let tick = 0; tick < 5; tick++) {
      const result = loadBalancer.step({
        config: small,
        state,
        health: UP,
        arrivals: { read: 3000, write: 0 },
        tickSeconds: 1,
      });
      expect(result.latency.read.p50Ms).toBeLessThanOrEqual(100);
      expect(result.latency.read.p99Ms).toBeLessThanOrEqual(100);
      expect(result.latency.read.p50Ms).toBeGreaterThanOrEqual(50);
      state = result.state;
    }
  });

  it("fails everything when down", () => {
    const result = step({ read: 900, write: 100 }, DOWN);
    expect(result.served).toEqual({ read: 0, write: 0 });
    expect(result.forwarded).toEqual({ read: 0, write: 0 });
    expect(result.failed.read).toBeCloseTo(900, 9);
    expect(result.failed.write).toBeCloseTo(100, 9);
  });

  it("is slower and has less capacity when degraded", () => {
    const small = LoadBalancerConfigSchema.parse({ maxRps: 1000 });
    const healthy = step({ read: 600, write: 0 }, UP, small);
    const degraded = step({ read: 600, write: 0 }, { status: "degraded", factor: 0.5 }, small);
    expect(degraded.utilisation).toBeCloseTo(2 * healthy.utilisation, 9);
    expect(degraded.latency.read.p50Ms).toBeGreaterThan(healthy.latency.read.p50Ms);
  });

  it("validates its config", () => {
    expect(LoadBalancerConfigSchema.parse({})).toEqual({
      latencyMs: 1,
      maxRps: 100_000,
      timeoutMs: 30_000,
      shedReadShare: 0,
    });
    expect(LoadBalancerConfigSchema.safeParse({ shedReadShare: 1 }).success).toBe(true);
    expect(LoadBalancerConfigSchema.safeParse({ shedReadShare: -0.1 }).success).toBe(false);
    expect(LoadBalancerConfigSchema.safeParse({ shedReadShare: 1.1 }).success).toBe(false);
    expect(LoadBalancerConfigSchema.safeParse({ maxRps: 0 }).success).toBe(false);
    expect(LoadBalancerConfigSchema.safeParse({ latencyMs: -1 }).success).toBe(false);
    expect(LoadBalancerConfigSchema.safeParse({ servers: 2 }).success).toBe(false);
  });

  it("has a positive cost that grows with throughput", () => {
    const low = loadBalancer.monthlyCostUsd(LoadBalancerConfigSchema.parse({ maxRps: 10_000 }));
    const high = loadBalancer.monthlyCostUsd(LoadBalancerConfigSchema.parse({ maxRps: 200_000 }));
    expect(low).toBeGreaterThan(0);
    expect(high).toBeGreaterThan(low);
  });

  describe("load shedding", () => {
    const shedding = LoadBalancerConfigSchema.parse({ shedReadShare: 0.6 });

    it("turns away the share of reads at once, as failures, and lets every write through", () => {
      const result = step({ read: 900, write: 100 }, UP, shedding);
      expect(result.failed.read).toBeCloseTo(540, 6);
      expect(result.failed.write).toBeCloseTo(0, 9);
      expect(result.served.read).toBeCloseTo(360, 6);
      expect(result.served.write).toBeCloseTo(100, 6);
      expect(result.forwarded).toEqual(result.served);
    });

    it("adds no latency and uses no capacity for what it turns away", () => {
      const small = LoadBalancerConfigSchema.parse({ maxRps: 1000, shedReadShare: 0.5 });
      const result = step({ read: 1000, write: 200 }, UP, small);
      // Only the 500 reads and 200 writes it lets through count against its 1000 rps.
      expect(result.utilisation).toBeCloseTo(0.7, 9);
      const unshed = step({ read: 500, write: 200 }, UP, LoadBalancerConfigSchema.parse({ maxRps: 1000 }));
      expect(result.latency).toEqual(unshed.latency);
    });

    it("gives exactly the same numbers as before with a share of 0", () => {
      const zero = LoadBalancerConfigSchema.parse({ shedReadShare: 0 });
      expect(step({ read: 900, write: 100 }, UP, zero)).toEqual(step({ read: 900, write: 100 }));
    });

    it("turns away every read with a share of 1", () => {
      const all = LoadBalancerConfigSchema.parse({ shedReadShare: 1 });
      const result = step({ read: 900, write: 100 }, UP, all);
      expect(result.served.read).toBe(0);
      expect(result.failed.read).toBeCloseTo(900, 9);
      expect(result.served.write).toBeCloseTo(100, 6);
    });

    it("clamps a share outside 0 to 1, as a revived state could carry one", () => {
      const arrivals = { read: 900, write: 100 };
      const over = step(arrivals, UP, { ...shedding, shedReadShare: 1.5 });
      expect(over.failed.read).toBeCloseTo(900, 9);
      expect(over.served.read).toBe(0);
      const under = step(arrivals, UP, { ...shedding, shedReadShare: -0.5 });
      expect(under.failed.read).toBeCloseTo(0, 9);
      expect(under.served.read).toBeCloseTo(900, 6);
    });

    it("still fails everything when down", () => {
      const result = step({ read: 900, write: 100 }, DOWN, shedding);
      expect(result.served).toEqual({ read: 0, write: 0 });
      expect(result.failed.read).toBeCloseTo(900, 9);
      expect(result.failed.write).toBeCloseTo(100, 9);
    });

    it("conserves requests, with a backlog, when overloaded", () => {
      const small = LoadBalancerConfigSchema.parse({ maxRps: 1000, timeoutMs: 5000, shedReadShare: 0.4 });
      let state = loadBalancer.initialState(small);
      let backlogIn = 0;
      for (let tick = 0; tick < 4; tick++) {
        const arrivals = { read: 2000, write: 500 };
        const result = loadBalancer.step({ config: small, state, health: UP, arrivals, tickSeconds: 1 });
        const input = arrivals.read + arrivals.write + backlogIn;
        const output =
          result.served.read + result.served.write + result.failed.read + result.failed.write + result.backlog;
        expect(output).toBeCloseTo(input, 6);
        state = result.state;
        backlogIn = result.backlog;
      }
      expect(backlogIn).toBeGreaterThan(0);
    });
  });
});
