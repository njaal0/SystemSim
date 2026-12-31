import { describe, expect, it } from "vitest";

import { database, DatabaseConfigSchema, type DatabaseConfig } from "./database.ts";
import type { QueueState } from "./mixedQueue.ts";
import { totalRate } from "./rates.ts";
import type { ComponentHealth, Rates } from "./types.ts";

const UP: ComponentHealth = { status: "up", factor: 1 };
const DOWN: ComponentHealth = { status: "down", factor: 1 };
/** 2 cores; reads 5 ms, writes 20 ms. */
const config = DatabaseConfigSchema.parse({ cores: 2, serviceTimeMs: { read: 5, write: 20 }, timeoutMs: 1000 });

function step(arrivals: Rates, health: ComponentHealth = UP, cfg: DatabaseConfig = config) {
  return database.step({ config: cfg, state: database.initialState(cfg), health, arrivals, tickSeconds: 1 });
}

describe("database", () => {
  it("serves below capacity and forwards nothing", () => {
    const result = step({ read: 100, write: 20 });
    expect(result.served.read).toBeCloseTo(100, 3);
    expect(result.served.write).toBeCloseTo(20, 3);
    expect(result.forwarded).toEqual({ read: 0, write: 0 });
  });

  it("uses the arrival-weighted mean service time", () => {
    // S = (100·5 + 20·20) / 120 = 7.5 ms, capacity = 2 / 0.0075 ≈ 266.7 rps.
    const result = step({ read: 100, write: 20 });
    expect(result.utilisation).toBeCloseTo(120 / (2000 / 7.5), 9);
  });

  it("splits served and failed in proportion to arrivals when overloaded", () => {
    const result = step({ read: 500, write: 500 });
    expect(result.served.read).toBeCloseTo(result.served.write, 6);
    expect(result.failed.read).toBeCloseTo(result.failed.write, 6);
    expect(result.failed.read).toBeGreaterThan(0);
  });

  it("serves a write backlog at write speed after the mix shifts to reads", () => {
    // 1 core: writes take 20 ms (50 rps), reads 5 ms (200 rps).
    const oneCore = DatabaseConfigSchema.parse({ cores: 1, serviceTimeMs: { read: 5, write: 20 } });
    const run = (arrivals: Rates, state: QueueState) =>
      database.step({ config: oneCore, state, health: UP, arrivals, tickSeconds: 1 });

    // Tick 1: 200 writes/s against 50/s of capacity leaves about 150 writes queued.
    const tick1 = run({ read: 0, write: 200 }, database.initialState(oneCore));
    expect(tick1.backlog).toBeGreaterThan(145);
    expect(tick1.state.backlogReadShare).toBe(0);

    // Tick 2: only 10 reads/s arrive. The queue is still almost all writes, so
    // it serves about 50 rps, almost all of them writes.
    const tick2 = run({ read: 10, write: 0 }, tick1.state);
    expect(tick2.served.read).toBeLessThanOrEqual(10);
    expect(tick2.served.read).toBeLessThan(5);
    expect(tick2.served.write).toBeGreaterThan(45);
    expect(tick2.served.read + tick2.served.write).toBeLessThan(55);

    // About 3 s of write work: still queued after tick 3, gone after tick 5.
    const tick3 = run({ read: 0, write: 0 }, tick2.state);
    const tick4 = run({ read: 0, write: 0 }, tick3.state);
    const tick5 = run({ read: 0, write: 0 }, tick4.state);
    expect(tick3.backlog).toBeGreaterThan(40);
    expect(tick4.backlog).toBeLessThan(10);
    expect(tick5.backlog).toBe(0);
    // Per class, every queued write and every arriving read is served once.
    const later = [tick2, tick3, tick4, tick5];
    const total = (c: "read" | "write"): number => later.reduce((sum, t) => sum + t.served[c] + t.failed[c], 0);
    expect(total("write")).toBeCloseTo(tick1.backlog, 6);
    expect(total("read")).toBeCloseTo(10, 6);
  });

  it("writes cost more capacity than reads", () => {
    const reads = step({ read: 200, write: 0 });
    const writes = step({ read: 0, write: 200 });
    expect(writes.utilisation).toBeCloseTo(4 * reads.utilisation, 9);
  });

  it("fails everything fast when down", () => {
    const result = step({ read: 100, write: 20 }, DOWN);
    expect(result.served).toEqual({ read: 0, write: 0 });
    expect(result.failed.read).toBeCloseTo(100, 9);
    expect(result.failed.write).toBeCloseTo(20, 9);
  });

  it("runs slower when degraded", () => {
    const healthy = step({ read: 100, write: 20 });
    const degraded = step({ read: 100, write: 20 }, { status: "degraded", factor: 0.25 });
    expect(degraded.utilisation).toBeCloseTo(4 * healthy.utilisation, 9);
    expect(degraded.latency.read.p50Ms).toBeGreaterThan(healthy.latency.read.p50Ms);
    expect(degraded.latency.write.p50Ms).toBeGreaterThan(healthy.latency.write.p50Ms);
  });

  it("reports latency per class, not a blend: reads ≈ 5 ms, writes ≈ 20 ms at low load", () => {
    // 2 cores at 2 rps: under 1% of queries wait at all, so each class sees
    // its own service time, read-heavy or write-heavy.
    for (const arrivals of [{ read: 1.8, write: 0.2 }, { read: 0.2, write: 1.8 }]) {
      const result = step(arrivals);
      expect(result.latency.read.p50Ms).toBeCloseTo(5, 1);
      expect(result.latency.read.p99Ms).toBeCloseTo(5, 0);
      expect(result.latency.write.p50Ms).toBeCloseTo(20, 1);
      expect(result.latency.write.p99Ms).toBeCloseTo(20, 0);
    }
  });

  it("gives both classes the same wait and caps each at the timeout", () => {
    // Overloaded: a long shared wait. Writes are 15 ms slower than reads,
    // except where the timeout (1000 ms) caps them.
    let state = database.initialState(config);
    for (let tick = 0; tick < 5; tick++) {
      const result = database.step({ config, state, health: UP, arrivals: { read: 300, write: 100 }, tickSeconds: 1 });
      for (const p of ["p50Ms", "p99Ms"] as const) {
        expect(result.latency.read[p]).toBeLessThanOrEqual(1000);
        expect(result.latency.write[p]).toBeLessThanOrEqual(1000);
        expect(result.latency.write[p]).toBeCloseTo(Math.min(1000, result.latency.read[p] + 15), 6);
      }
      state = result.state;
    }
  });

  it("validates its config", () => {
    expect(DatabaseConfigSchema.safeParse({}).success).toBe(true);
    expect(DatabaseConfigSchema.safeParse({ cores: 0 }).success).toBe(false);
    expect(DatabaseConfigSchema.safeParse({ cores: "4" }).success).toBe(false);
    expect(DatabaseConfigSchema.safeParse({ timeoutMs: 0 }).success).toBe(false);
    expect(DatabaseConfigSchema.safeParse({ index: true }).success).toBe(false);
    expect(DatabaseConfigSchema.safeParse({ storageGb: 0 }).success).toBe(false);
    expect(DatabaseConfigSchema.parse({}).storageGb).toBe(100);
    expect(DatabaseConfigSchema.parse({}).abandonedWorkShare).toBe(0);
    expect(DatabaseConfigSchema.safeParse({ abandonedWorkShare: 0.9 }).success).toBe(true);
    expect(DatabaseConfigSchema.safeParse({ abandonedWorkShare: 0.91 }).success).toBe(false);
    expect(DatabaseConfigSchema.safeParse({ abandonedWorkShare: -0.1 }).success).toBe(false);
  });

  it("serves less in an overload when it works on abandoned queries, and reports the waste", () => {
    // S = 12.5 ms: 2 cores serve 160 rps, and 400 rps arrive.
    const overload = { read: 200, write: 200 };
    const wasteful = DatabaseConfigSchema.parse({ ...config, abandonedWorkShare: 0.5 });
    const free = step(overload);
    const wasting = step(overload, UP, wasteful);
    expect(free.wastedShare).toBe(0);
    expect(wasting.wastedShare).toBeGreaterThan(0);
    expect(totalRate(wasting.served)).toBeLessThan(totalRate(free.served));
    expect(wasting.backlog).toBe(free.backlog);
    // The waste is shared by both classes: they are in the same queue.
    expect(wasting.served.read).toBeCloseTo(wasting.served.write, 6);
  });

  it("does not waste anything below capacity or when down", () => {
    const wasteful = DatabaseConfigSchema.parse({ ...config, abandonedWorkShare: 0.5 });
    expect(step({ read: 100, write: 20 }, UP, wasteful)).toEqual(step({ read: 100, write: 20 }));
    expect(step({ read: 100, write: 20 }, DOWN, wasteful).wastedShare).toBe(0);
  });

  it("has a positive cost that grows with cores", () => {
    const small = database.monthlyCostUsd(DatabaseConfigSchema.parse({ cores: 2 }));
    const big = database.monthlyCostUsd(DatabaseConfigSchema.parse({ cores: 16 }));
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small);
  });

  it("costs more with more storage", () => {
    const small = database.monthlyCostUsd(DatabaseConfigSchema.parse({ storageGb: 100 }));
    const big = database.monthlyCostUsd(DatabaseConfigSchema.parse({ storageGb: 130 }));
    expect(big).toBeGreaterThan(small);
  });
});
