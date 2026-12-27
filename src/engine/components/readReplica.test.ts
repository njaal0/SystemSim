import { describe, expect, it } from "vitest";

import { database, DatabaseConfigSchema } from "./database.ts";
import { readReplica } from "./readReplica.ts";
import type { ComponentHealth, Rates } from "./types.ts";

const UP: ComponentHealth = { status: "up", factor: 1 };
const DOWN: ComponentHealth = { status: "down", factor: 1 };
const DEGRADED: ComponentHealth = { status: "degraded", factor: 0.5 };
/** 2 cores; reads 5 ms, writes 20 ms. */
const config = readReplica.configSchema.parse({ cores: 2, serviceTimeMs: { read: 5, write: 20 }, timeoutMs: 1000 });

describe("readReplica", () => {
  it("is labelled as a read replica, with its own type name", () => {
    expect(readReplica.type).toBe("readReplica");
    expect(readReplica.label).toBe("Read replica");
  });

  it("takes the database's config, defaults included", () => {
    expect(readReplica.configSchema.parse({})).toEqual(DatabaseConfigSchema.parse({}));
    expect(readReplica.configSchema.safeParse({ cores: 0 }).success).toBe(false);
    expect(readReplica.configSchema.safeParse({ lagMs: 100 }).success).toBe(false);
  });

  it("behaves exactly like a database of the same size, over several ticks and every health", () => {
    // Below capacity, reads only (what the choice sends), and overloaded.
    const ticks: Array<[Rates, ComponentHealth]> = [
      [{ read: 100, write: 0 }, UP],
      [{ read: 300, write: 0 }, UP],
      [{ read: 500, write: 100 }, UP],
      [{ read: 100, write: 20 }, DEGRADED],
      [{ read: 100, write: 20 }, DOWN],
      [{ read: 0, write: 0 }, UP],
    ];
    let replicaState = readReplica.initialState(config);
    let dbState = database.initialState(config);
    for (const [arrivals, health] of ticks) {
      const replica = readReplica.step({ config, state: replicaState, health, arrivals, tickSeconds: 1 });
      const db = database.step({ config, state: dbState, health, arrivals, tickSeconds: 1 });
      expect(replica).toEqual(db);
      replicaState = replica.state;
      dbState = db.state;
    }
  });

  it("serves reads below capacity and forwards nothing", () => {
    const result = readReplica.step({
      config,
      state: readReplica.initialState(config),
      health: UP,
      arrivals: { read: 200, write: 0 },
      tickSeconds: 1,
    });
    expect(result.served.read).toBeCloseTo(200, 3);
    expect(result.failed.read).toBeCloseTo(0, 3);
    expect(result.forwarded).toEqual({ read: 0, write: 0 });
    // 200 reads × 5 ms over 2 cores.
    expect(result.utilisation).toBeCloseTo(0.5, 9);
  });

  it("costs the same as a database of the same size", () => {
    for (const raw of [{}, { cores: 2 }, { cores: 16, storageGb: 130 }]) {
      const parsed = DatabaseConfigSchema.parse(raw);
      expect(readReplica.monthlyCostUsd(parsed)).toBe(database.monthlyCostUsd(parsed));
    }
  });
});
