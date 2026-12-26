import { describe, expect, it } from "vitest";

import type { Load, UserPattern } from "../scenario/schema.ts";
import { offeredLoad, usersAt } from "./load.ts";

describe("usersAt", () => {
  it("steady: the same at every tick", () => {
    const users: UserPattern = { pattern: "steady", users: 500 };
    expect([0, 1, 99, 1000].map((tick) => usersAt(users, tick, 100))).toEqual([500, 500, 500, 500]);
  });

  it("growth: from `from` at tick 0 to `to` at the last tick, linearly", () => {
    const users: UserPattern = { pattern: "growth", from: 1000, to: 2000 };
    expect(usersAt(users, 0, 11)).toBe(1000);
    expect(usersAt(users, 5, 11)).toBe(1500);
    expect(usersAt(users, 10, 11)).toBe(2000);
    expect(usersAt(users, 50, 11)).toBe(2000); // after the run: stays at `to`
  });

  it("growth: can shrink, and a one-tick run is already at `to`", () => {
    expect(usersAt({ pattern: "growth", from: 300, to: 100 }, 1, 3)).toBe(200);
    expect(usersAt({ pattern: "growth", from: 300, to: 100 }, 0, 1)).toBe(100);
  });

  it("spike: peak during [atTick, atTick + durationTicks), base outside", () => {
    const users: UserPattern = { pattern: "spike", base: 100, peak: 900, atTick: 10, durationTicks: 5 };
    expect(usersAt(users, 9, 60)).toBe(100);
    expect(usersAt(users, 10, 60)).toBe(900);
    expect(usersAt(users, 14, 60)).toBe(900);
    expect(usersAt(users, 15, 60)).toBe(100);
  });

  it("dailyPeak: base at the start of a period, peak half way, back to base at the end", () => {
    const users: UserPattern = { pattern: "dailyPeak", base: 100, peak: 300, periodTicks: 40 };
    expect(usersAt(users, 0, 200)).toBe(100);
    expect(usersAt(users, 10, 200)).toBeCloseTo(200, 9); // a quarter period: half way up
    expect(usersAt(users, 20, 200)).toBeCloseTo(300, 9);
    expect(usersAt(users, 40, 200)).toBeCloseTo(100, 9);
    expect(usersAt(users, 60, 200)).toBeCloseTo(300, 9);
  });
});

describe("offeredLoad", () => {
  it("is users × requests per user per second, split by the read ratio", () => {
    const load: Load = { users: { pattern: "steady", users: 1000 }, requestsPerUserPerSecond: 0.5, readRatio: 0.8 };
    const rates = offeredLoad(load, 3, 10);
    expect(rates.read).toBeCloseTo(400, 9);
    expect(rates.write).toBeCloseTo(100, 9);
  });

  it("follows the pattern over time", () => {
    const load: Load = { users: { pattern: "growth", from: 0, to: 100 }, requestsPerUserPerSecond: 2, readRatio: 1 };
    expect(offeredLoad(load, 0, 5)).toEqual({ read: 0, write: 0 });
    expect(offeredLoad(load, 4, 5)).toEqual({ read: 200, write: 0 });
  });
});
