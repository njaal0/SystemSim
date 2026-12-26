import { describe, expect, it } from "vitest";

import { appServer, AppServerConfigSchema, type AppServerConfig } from "./appServer.ts";
import type { ComponentHealth, Rates } from "./types.ts";

const UP: ComponentHealth = { status: "up", factor: 1 };
const DOWN: ComponentHealth = { status: "down", factor: 1 };
/** 4 servers; reads 20 ms, writes 40 ms. All-read capacity is 200 rps. */
const config = AppServerConfigSchema.parse({ servers: 4, serviceTimeMs: { read: 20, write: 40 }, timeoutMs: 2000 });

function step(arrivals: Rates, health: ComponentHealth = UP, cfg: AppServerConfig = config) {
  return appServer.step({ config: cfg, state: appServer.initialState(cfg), health, arrivals, tickSeconds: 1 });
}

describe("appServer", () => {
  it("serves and forwards everything below capacity", () => {
    const result = step({ read: 60, write: 20 });
    expect(result.served.read).toBeCloseTo(60, 3);
    expect(result.served.write).toBeCloseTo(20, 3);
    expect(result.forwarded).toEqual(result.served);
    // Each class: the shared wait plus its own service time.
    expect(result.latency.read.p50Ms).toBeGreaterThanOrEqual(20);
    expect(result.latency.write.p50Ms).toBeGreaterThanOrEqual(40);
    expect(result.latency.write.p50Ms - result.latency.read.p50Ms).toBeCloseTo(20, 9);
  });

  it("uses the arrival-weighted mean service time", () => {
    // 75% reads at 20 ms, 25% writes at 40 ms: S = 25 ms, capacity = 160 rps.
    const result = step({ read: 60, write: 20 });
    expect(result.utilisation).toBeCloseTo(80 / 160, 9);
  });

  it("splits served and failed in proportion to arrivals when overloaded", () => {
    const result = step({ read: 300, write: 100 });
    expect(result.served.read / result.served.write).toBeCloseTo(3, 6);
    expect(result.failed.read / result.failed.write).toBeCloseTo(3, 6);
    expect(result.served.read + result.served.write).toBeCloseTo(160, 3);
  });

  it("fails everything fast when down", () => {
    const result = step({ read: 60, write: 20 }, DOWN);
    expect(result.served).toEqual({ read: 0, write: 0 });
    expect(result.forwarded).toEqual({ read: 0, write: 0 });
    expect(result.failed.read).toBeCloseTo(60, 9);
    expect(result.failed.write).toBeCloseTo(20, 9);
  });

  it("runs slower when degraded", () => {
    const healthy = step({ read: 60, write: 20 });
    const degraded = step({ read: 60, write: 20 }, { status: "degraded", factor: 0.5 });
    expect(degraded.utilisation).toBeCloseTo(2 * healthy.utilisation, 9);
    for (const c of ["read", "write"] as const) {
      expect(degraded.latency[c].p50Ms).toBeGreaterThanOrEqual(2 * healthy.latency[c].p50Ms);
    }
  });

  it("treats a degraded factor of 0 as down", () => {
    const result = step({ read: 60, write: 20 }, { status: "degraded", factor: 0 });
    expect(result.served).toEqual({ read: 0, write: 0 });
  });

  it("carries its backlog into the next tick", () => {
    const first = step({ read: 300, write: 0 });
    expect(first.backlog).toBeGreaterThan(0);
    const second = appServer.step({ config, state: first.state, health: UP, arrivals: { read: 0, write: 0 }, tickSeconds: 1 });
    expect(second.served.read).toBeGreaterThan(0);
    expect(second.backlog).toBeLessThan(first.backlog);
  });

  it("validates its config", () => {
    expect(AppServerConfigSchema.safeParse({}).success).toBe(true);
    expect(AppServerConfigSchema.safeParse({ servers: 0 }).success).toBe(false);
    expect(AppServerConfigSchema.safeParse({ servers: 1.5 }).success).toBe(false);
    expect(AppServerConfigSchema.safeParse({ serviceTimeMs: { read: 10 } }).success).toBe(false);
    expect(AppServerConfigSchema.safeParse({ serviceTimeMs: { read: 10, write: -1 } }).success).toBe(false);
    expect(AppServerConfigSchema.safeParse({ cores: 4 }).success).toBe(false);
  });

  it("has a positive cost that grows with servers", () => {
    const two = appServer.monthlyCostUsd(AppServerConfigSchema.parse({ servers: 2 }));
    const eight = appServer.monthlyCostUsd(AppServerConfigSchema.parse({ servers: 8 }));
    expect(two).toBeGreaterThan(0);
    expect(eight).toBeGreaterThan(two);
  });
});
