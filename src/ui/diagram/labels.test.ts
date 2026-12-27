import { describe, expect, it } from "vitest";

import { edgeClassesLabel, formatRetries, hasNoCapacity, healthLabel, shortId, typeLabel } from "./labels.ts";

describe("diagram labels", () => {
  it("labels retries with the shared rate format", () => {
    expect(formatRetries(565.2)).toBe("565 retries");
  });

  it("names health, with at least 1% speed for a degraded node and down for a factor of 0", () => {
    expect(healthLabel({ status: "up", factor: 1 })).toBe("up");
    expect(healthLabel({ status: "down", factor: 0 })).toBe("down");
    expect(healthLabel({ status: "degraded", factor: 0.5 })).toBe("degraded (50% speed)");
    expect(healthLabel({ status: "degraded", factor: 0.001 })).toBe("degraded (1% speed)");
    expect(healthLabel({ status: "degraded", factor: 0 })).toBe("down");
    expect(healthLabel({ status: "degraded", factor: Number.NaN })).toBe("down");
  });

  it("knows when a node has no capacity", () => {
    expect(hasNoCapacity({ status: "down", factor: 0 })).toBe(true);
    expect(hasNoCapacity({ status: "degraded", factor: 0 })).toBe(true);
    expect(hasNoCapacity({ status: "degraded", factor: 0.2 })).toBe(false);
    expect(hasNoCapacity({ status: "up", factor: 1 })).toBe(false);
  });

  it("names a read replica, and falls back to the raw type for an unknown one", () => {
    expect(typeLabel("readReplica")).toBe("Read replica");
    expect(typeLabel("database")).toBe("Database");
    expect(typeLabel("queue")).toBe("queue");
  });

  it("says which classes an edge carries only when it does not carry them all", () => {
    expect(edgeClassesLabel(["read"])).toBe("reads only");
    expect(edgeClassesLabel(["write"])).toBe("writes only");
    expect(edgeClassesLabel(undefined)).toBeUndefined();
    expect(edgeClassesLabel([])).toBeUndefined();
    expect(edgeClassesLabel(["read", "write"])).toBeUndefined();
    expect(edgeClassesLabel(["write", "read"])).toBeUndefined();
  });

  it("shortens ids longer than 16 characters", () => {
    expect(shortId("db")).toBe("db");
    expect(shortId("exactly-16-chars")).toBe("exactly-16-chars");
    expect(shortId("primary-database-eu-west-1")).toBe("primary-databas…");
  });
});
