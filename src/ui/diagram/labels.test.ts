import { describe, expect, it } from "vitest";

import { formatRate, formatRps, hasNoCapacity, healthLabel, shortId } from "./labels.ts";

describe("diagram labels", () => {
  it.each([
    [1234.5, "1,235 rps"],
    [0.42, "0.4 rps"],
    [0, "0 rps"],
    [0.01, "<0.1 rps"],
    [-0.000001, "0 rps"],
    [9_999, "9,999 rps"],
    [10_000, "10K rps"],
    [25_400, "25.4K rps"],
    [1_234_567, "1.23M rps"],
    [Number.NaN, "–"],
    [Number.POSITIVE_INFINITY, "–"],
  ])("formats %s as %s", (rps, text) => {
    expect(formatRps(rps)).toBe(text);
  });

  it("formats a bare rate the same way, without the unit", () => {
    expect(formatRate(565.2)).toBe("565");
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

  it("shortens ids longer than 16 characters", () => {
    expect(shortId("db")).toBe("db");
    expect(shortId("exactly-16-chars")).toBe("exactly-16-chars");
    expect(shortId("primary-database-eu-west-1")).toBe("primary-databas…");
  });
});
