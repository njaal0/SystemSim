import { describe, expect, it } from "vitest";

import { cache, CacheConfigSchema, cacheWarmth, effectiveHitRate, type CacheConfig, type CacheState } from "./cache.ts";
import { database, DatabaseConfigSchema } from "./database.ts";
import type { ComponentHealth, Rates } from "./types.ts";

const UP: ComponentHealth = { status: "up", factor: 1 };
const DOWN: ComponentHealth = { status: "down", factor: 1 };
const config = CacheConfigSchema.parse({ hitRate: 0.9, warmupSeconds: 10 });

function step(
  arrivals: Rates,
  health: ComponentHealth = UP,
  cfg: CacheConfig = config,
  state: CacheState = cache.initialState(cfg),
) {
  return cache.step({ config: cfg, state, health, arrivals, tickSeconds: 1 });
}

describe("cache", () => {
  it("serves everything it accepts and forwards only misses and writes", () => {
    // Write share 0.1, so the effective hit rate is 0.9 × 1 × 0.9 = 0.81.
    const result = step({ read: 900, write: 100 });
    expect(result.served.read).toBeCloseTo(900, 3);
    expect(result.served.write).toBeCloseTo(100, 3);
    expect(result.forwarded.read).toBeCloseTo(900 * (1 - 0.81), 3);
    expect(result.forwarded.write).toBeCloseTo(100, 3);
    expect(result.latency.read.p50Ms).toBeCloseTo(1, 2);
    // Reads and writes do the same work in the cache.
    expect(result.latency.write).toEqual(result.latency.read);
  });

  it("forwards no reads at a full hit rate with no writes", () => {
    const result = step({ read: 1000, write: 0 }, UP, CacheConfigSchema.parse({ hitRate: 1 }));
    expect(result.forwarded.read).toBeCloseTo(0, 6);
  });

  it("computes the effective hit rate as documented", () => {
    expect(effectiveHitRate(0.8, 0.5, 0.25)).toBeCloseTo(0.8 * 0.5 * 0.75, 12);
    expect(effectiveHitRate(0.8, 1, 0)).toBeCloseTo(0.8, 12);
    // Out-of-range or NaN inputs are clamped, so the result stays in [0, 1].
    expect(effectiveHitRate(0.8, Number.NaN, 0)).toBe(0);
    expect(effectiveHitRate(0.8, 2, -1)).toBeCloseTo(0.8, 12);
  });

  // Engine behaviour 4, component level.
  it("forwards fewer reads at a higher hit rate", () => {
    const arrivals = { read: 950, write: 50 };
    const low = step(arrivals, UP, CacheConfigSchema.parse({ hitRate: 0.5 }));
    const high = step(arrivals, UP, CacheConfigSchema.parse({ hitRate: 0.95 }));
    expect(high.forwarded.read).toBeLessThan(low.forwarded.read / 2);
  });

  it("is bypassed when down: passes everything on as served and forwarded, fails nothing", () => {
    const arrivals = { read: 950, write: 50 };
    const result = step(arrivals, DOWN);
    expect(result.served).toEqual(arrivals);
    expect(result.forwarded).toEqual(arrivals);
    expect(result.failed).toEqual({ read: 0, write: 0 });
    expect(result.latency).toEqual({ read: { p50Ms: 0, p99Ms: 0 }, write: { p50Ms: 0, p99Ms: 0 } });
    expect(result.utilisation).toBe(0);
    expect(result.state.warmth).toBe(0);
  });

  it("passes its backlog on too when it goes down, instead of failing it", () => {
    // Overload a small cache with a 75/25 mix to build a backlog.
    const small = CacheConfigSchema.parse({ maxRps: 1000 });
    const overloaded = step({ read: 3000, write: 1000 }, UP, small);
    const backlog = overloaded.backlog;
    expect(backlog).toBeGreaterThan(2000);

    const arrivals = { read: 100, write: 100 };
    const result = step(arrivals, DOWN, small, overloaded.state);
    expect(result.served.read).toBeCloseTo(100 + 0.75 * backlog, 6);
    expect(result.served.write).toBeCloseTo(100 + 0.25 * backlog, 6);
    expect(result.forwarded).toEqual(result.served);
    expect(result.failed).toEqual({ read: 0, write: 0 });
    expect(result.backlog).toBe(0);
    expect(result.state.backlog).toBe(0);
  });

  it("counts the writes in its backlog against the hit rate when nothing arrives", () => {
    // Tick 1 builds a half-write backlog; tick 2 only drains it.
    const small = CacheConfigSchema.parse({ maxRps: 1000 });
    const overloaded = step({ read: 1000, write: 1000 }, UP, small);
    expect(overloaded.backlog).toBeGreaterThan(900);

    const draining = step({ read: 0, write: 0 }, UP, small, overloaded.state);
    expect(draining.served.read).toBeGreaterThan(400);
    expect(draining.served.write).toBeCloseTo(draining.served.read, 6);
    // Write share 0.5: hit = 0.9 × 1 × 0.5 = 0.45, not 0.9.
    expect(draining.forwarded.read).toBeCloseTo(draining.served.read * (1 - 0.45), 6);
  });

  it("gives finite outputs for a state with warmth missing or NaN", () => {
    // As if loaded from damaged JSON that claims to be a cache state. Such a
    // state is read as cold (warmth 0).
    const missing = JSON.parse('{"backlog":0,"backlogReadShare":0.5}') as CacheState;
    const damaged: CacheState = { backlog: Number.NaN, backlogReadShare: Number.NaN, warmth: Number.NaN };
    for (const state of [missing, damaged]) {
      for (const health of [UP, DOWN]) {
        const result = step({ read: 900, write: 100 }, health, config, state);
        const numbers = [
          ...Object.values(result.served),
          ...Object.values(result.failed),
          ...Object.values(result.forwarded),
          result.latency.read.p50Ms,
          result.latency.read.p99Ms,
          result.latency.write.p50Ms,
          result.latency.write.p99Ms,
          result.utilisation,
          result.backlog,
          result.state.backlog,
          result.state.backlogReadShare,
          result.state.warmth,
        ];
        for (const n of numbers) {
          expect(Number.isFinite(n)).toBe(true);
          expect(n).toBeGreaterThanOrEqual(0);
        }
      }
      const up = step({ read: 900, write: 100 }, UP, config, state);
      expect(up.forwarded.read).toBeCloseTo(900, 6); // cold: every read misses
      expect(up.state.warmth).toBeCloseTo(0.1, 12);
    }
  });

  it("is bypassed when degraded to a factor of 0, the same as down", () => {
    const arrivals = { read: 950, write: 50 };
    expect(step(arrivals, { status: "degraded", factor: 0 })).toEqual(step(arrivals, DOWN));
  });

  // Engine behaviour 5.
  it("reduces database-bound traffic much less for a 50/50 mix than for 95/5", () => {
    const readHeavy = { read: 950, write: 50 };
    const mixed = { read: 500, write: 500 };
    const reduction = (arrivals: Rates): number => {
      const forwarded = step(arrivals).forwarded;
      return 1 - (forwarded.read + forwarded.write) / (arrivals.read + arrivals.write);
    };
    // 95/5: 1 − (950 · 0.145 + 50) / 1000 ≈ 81%. 50/50: 1 − (500 · 0.55 + 500) / 1000 = 22.5%.
    expect(reduction(readHeavy)).toBeGreaterThan(0.75);
    expect(reduction(mixed)).toBeLessThan(0.25);
    expect(reduction(readHeavy)).toBeGreaterThan(3 * reduction(mixed));
  });

  // Engine behaviour 5, at the database: chain the cache into a database.
  it("lowers database utilisation much less for a 50/50 mix than for 95/5", () => {
    const db = DatabaseConfigSchema.parse({}); // 4 cores, reads 5 ms, writes 10 ms
    const dbUtilisation = (arrivals: Rates): number =>
      database.step({ config: db, state: database.initialState(db), health: UP, arrivals, tickSeconds: 1 })
        .utilisation;
    const drop = (arrivals: Rates): number => 1 - dbUtilisation(step(arrivals).forwarded) / dbUtilisation(arrivals);

    // 95/5 at 400 rps: DB work 2100 → 475.5 ms/s, a drop of about 77%.
    // 50/50 at 400 rps: DB work 3000 → 2550 ms/s, a drop of about 15%.
    const readHeavy = drop({ read: 380, write: 20 });
    const mixed = drop({ read: 200, write: 200 });
    expect(readHeavy).toBeCloseTo(1 - 475.5 / 2100, 3);
    expect(mixed).toBeCloseTo(1 - 2550 / 3000, 3);
    expect(readHeavy).toBeGreaterThan(4 * mixed);
  });

  it("loses its warmth when down and warms up again over warmupSeconds", () => {
    const arrivals = { read: 1000, write: 0 };
    const down = step(arrivals, DOWN);
    expect(down.state.warmth).toBe(0);

    // First tick back: fully cold, so every read misses.
    let result = step(arrivals, UP, config, down.state);
    expect(result.forwarded.read).toBeCloseTo(1000, 3);

    const warmthByTick: number[] = [result.state.warmth];
    for (let i = 1; i < 10; i++) {
      result = step(arrivals, UP, config, result.state);
      warmthByTick.push(result.state.warmth);
    }
    expect(warmthByTick[0]).toBeCloseTo(0.1, 12);
    expect(warmthByTick[4]).toBeCloseTo(0.5, 12);
    expect(warmthByTick[9]).toBeCloseTo(1, 12); // 10 × 0.1 in floating point

    // Warm again: back to the full hit rate.
    result = step(arrivals, UP, config, result.state);
    expect(result.forwarded.read).toBeCloseTo(100, 3);
  });

  it("starts cold when startWarm is false", () => {
    const cold = CacheConfigSchema.parse({ startWarm: false });
    expect(cache.initialState(cold).warmth).toBe(0);
    expect(cache.initialState(config).warmth).toBe(1);
  });

  it("keeps its hits but slows down when degraded", () => {
    const small = CacheConfigSchema.parse({ maxRps: 2000 });
    const healthy = step({ read: 1000, write: 0 }, UP, small);
    const degraded = step({ read: 1000, write: 0 }, { status: "degraded", factor: 0.5 }, small);
    expect(degraded.utilisation).toBeCloseTo(2 * healthy.utilisation, 9);
    expect(degraded.latency.read.p50Ms).toBeGreaterThan(healthy.latency.read.p50Ms);
    expect(degraded.state.warmth).toBe(1);
  });

  it("validates its config", () => {
    expect(CacheConfigSchema.safeParse({}).success).toBe(true);
    expect(CacheConfigSchema.safeParse({ hitRate: 1.2 }).success).toBe(false);
    expect(CacheConfigSchema.safeParse({ hitRate: -0.1 }).success).toBe(false);
    expect(CacheConfigSchema.safeParse({ warmupSeconds: 0 }).success).toBe(false);
    expect(CacheConfigSchema.safeParse({ startWarm: "yes" }).success).toBe(false);
    expect(CacheConfigSchema.safeParse({ size: 10 }).success).toBe(false);
  });

  it("has a positive cost that grows with throughput", () => {
    const small = cache.monthlyCostUsd(CacheConfigSchema.parse({ maxRps: 10_000 }));
    const big = cache.monthlyCostUsd(CacheConfigSchema.parse({ maxRps: 100_000 }));
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small);
  });
});

describe("cache timeout vs fixed latency", () => {
  it("does not time out requests whose fixed latency fits within a tight timeout", () => {
    // queueTick charges the queue's own service time against the timeout; the
    // fixed-latency wrapper must give it back, or this config fails 100%.
    const config = CacheConfigSchema.parse({ latencyMs: 0.5, timeoutMs: 1, maxRps: 1000, hitRate: 1 });
    const result = cache.step({
      config,
      state: cache.initialState(config),
      health: { status: "up", factor: 1 },
      arrivals: { read: 10, write: 0 },
      tickSeconds: 1,
    });
    expect(result.failed.read).toBeLessThan(0.1);
    expect(result.latency.read.p99Ms).toBeLessThanOrEqual(1);
  });
});

describe("cacheWarmth", () => {
  it("reads the warmth from a cache's state", () => {
    expect(cacheWarmth(cache.initialState(CacheConfigSchema.parse({})))).toBe(1);
    expect(cacheWarmth({ backlog: 0, warmth: 0.25 })).toBe(0.25);
  });

  it("counts a missing or invalid warmth as 0 and clamps one outside [0, 1]", () => {
    for (const state of [undefined, null, 3, {}, { warmth: "full" }, { warmth: Number.NaN }, { warmth: -1 }]) {
      expect(cacheWarmth(state)).toBe(0);
    }
    expect(cacheWarmth({ warmth: 2 })).toBe(1);
  });
});
