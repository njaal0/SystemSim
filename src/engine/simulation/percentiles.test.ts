import { describe, expect, it } from "vitest";

import {
  fitShiftedExponential,
  mixturePercentiles,
  shiftedExponentialCdf,
  shiftedExponentialQuantile,
} from "./percentiles.ts";

describe("fitShiftedExponential", () => {
  it.each([
    [10, 20],
    [5, 30],
    [100, 101],
    [2, 13], // p99 just under 6.64 × p50: no clamp
  ])("goes exactly through p50 = %d and p99 = %d", (p50, p99) => {
    const fit = fitShiftedExponential(p50, p99);
    expect(fit.shiftMs).toBeGreaterThanOrEqual(0);
    expect(shiftedExponentialQuantile(fit, 0.5)).toBeCloseTo(p50, 9);
    expect(shiftedExponentialQuantile(fit, 0.99)).toBeCloseTo(p99, 9);
    expect(shiftedExponentialCdf(fit, p50)).toBeCloseTo(0.5, 12);
    expect(shiftedExponentialCdf(fit, p99)).toBeCloseTo(0.99, 12);
  });

  it("uses rate = (ln 100 − ln 2) / (p99 − p50) and shift = p50 − ln 2 / rate", () => {
    const fit = fitShiftedExponential(10, 20);
    const rate = (Math.log(100) - Math.log(2)) / 10;
    expect(fit.rate).toBeCloseTo(rate, 12);
    expect(fit.shiftMs).toBeCloseTo(10 - Math.log(2) / rate, 12);
  });

  it("is a point mass when p99 = p50, and uses the larger value if p99 < p50", () => {
    expect(fitShiftedExponential(7, 7)).toEqual({ shiftMs: 7, rate: Infinity });
    expect(fitShiftedExponential(9, 4)).toEqual({ shiftMs: 9, rate: Infinity });
    expect(fitShiftedExponential(0, 0)).toEqual({ shiftMs: 0, rate: Infinity });
    const point = fitShiftedExponential(7, 7);
    expect(shiftedExponentialCdf(point, 6.999)).toBe(0);
    expect(shiftedExponentialCdf(point, 7)).toBe(1);
    expect(shiftedExponentialQuantile(point, 0.99)).toBe(7);
  });

  it("clamps a negative shift to 0 and refits through p99, which keeps the p99 and overstates the p50", () => {
    // p99 = 100 × p50: the exact fit would need shift < 0.
    const fit = fitShiftedExponential(1, 100);
    expect(fit.shiftMs).toBe(0);
    expect(fit.rate).toBeCloseTo(Math.log(100) / 100, 12);
    expect(shiftedExponentialQuantile(fit, 0.99)).toBeCloseTo(100, 9);
    expect(shiftedExponentialQuantile(fit, 0.5)).toBeCloseTo((100 * Math.log(2)) / Math.log(100), 9);
    expect(shiftedExponentialQuantile(fit, 0.5)).toBeGreaterThan(1);
  });

  it("treats negative and non-finite inputs as 0", () => {
    expect(fitShiftedExponential(-5, Number.NaN)).toEqual({ shiftMs: 0, rate: Infinity });
  });
});

describe("mixturePercentiles", () => {
  it("returns a single path's own p50 and p99", () => {
    for (const [p50Ms, p99Ms] of [
      [10, 20],
      [3, 3],
      [12.5, 80],
    ] as const) {
      const mix = mixturePercentiles([{ weight: 42, p50Ms, p99Ms }]);
      expect(mix.p50Ms).toBeCloseTo(p50Ms, 9);
      expect(mix.p99Ms).toBeCloseTo(p99Ms, 9);
    }
  });

  it("gives the same result for two identical paths as for one", () => {
    const one = mixturePercentiles([{ weight: 1, p50Ms: 15, p99Ms: 60 }]);
    const two = mixturePercentiles([
      { weight: 3, p50Ms: 15, p99Ms: 60 },
      { weight: 7, p50Ms: 15, p99Ms: 60 },
    ]);
    expect(two.p50Ms).toBeCloseTo(one.p50Ms, 9);
    expect(two.p99Ms).toBeCloseTo(one.p99Ms, 9);
  });

  const fast = { p50Ms: 10, p99Ms: 20 };
  const slow = { p50Ms: 1000, p99Ms: 2000 };

  it("a 99/1 mix of a fast and a very slow path: p50 near the fast path, p99 at the boundary between them", () => {
    const mix = mixturePercentiles([
      { weight: 99, ...fast },
      { weight: 1, ...slow },
    ]);
    expect(mix.p50Ms).toBeGreaterThan(fast.p50Ms);
    expect(mix.p50Ms).toBeLessThan(fast.p50Ms * 1.05);
    // Exactly 1% is slow, so the p99 sits where the fast path has ended and
    // the slow one has not yet begun.
    expect(mix.p99Ms).toBeGreaterThan(fast.p99Ms);
    expect(mix.p99Ms).toBeLessThan(slow.p50Ms);
  });

  it("with 2% slow, the p99 is about the slow path's median; with 0.5% slow, it stays near the fast path", () => {
    const twoPercent = mixturePercentiles([
      { weight: 98, ...fast },
      { weight: 2, ...slow },
    ]);
    // 0.98 × F_fast + 0.02 × F_slow = 0.99, with F_fast ≈ 1, gives F_slow ≈ 0.5.
    expect(twoPercent.p99Ms).toBeCloseTo(slow.p50Ms, 3);

    const halfPercent = mixturePercentiles([
      { weight: 99.5, ...fast },
      { weight: 0.5, ...slow },
    ]);
    // 0.995 × F_fast = 0.99 (F_slow is 0 this low): the fast path's 0.99/0.995 quantile.
    const fastFit = fitShiftedExponential(fast.p50Ms, fast.p99Ms);
    expect(halfPercent.p99Ms).toBeCloseTo(shiftedExponentialQuantile(fastFit, 0.99 / 0.995), 6);
    expect(halfPercent.p99Ms).toBeGreaterThan(fast.p99Ms);
    expect(halfPercent.p99Ms).toBeLessThan(fast.p99Ms * 1.1);
  });

  it("is monotone in the weights: more weight on the slow path never lowers p50 or p99", () => {
    let previous = { p50Ms: 0, p99Ms: 0 };
    for (const slowWeight of [0, 0.1, 0.5, 1, 2, 5, 20, 50, 80, 99, 100]) {
      const mix = mixturePercentiles([
        { weight: 100 - slowWeight, ...fast },
        { weight: slowWeight, ...slow },
      ]);
      expect(mix.p50Ms).toBeGreaterThanOrEqual(previous.p50Ms);
      expect(mix.p99Ms).toBeGreaterThanOrEqual(previous.p99Ms);
      previous = mix;
    }
    expect(previous.p50Ms).toBeCloseTo(slow.p50Ms, 6);
  });

  it("always lies between the paths' own percentiles", () => {
    const mix = mixturePercentiles([
      { weight: 3, p50Ms: 5, p99Ms: 9 },
      { weight: 2, p50Ms: 30, p99Ms: 300 },
      { weight: 1, p50Ms: 8, p99Ms: 8 },
    ]);
    expect(mix.p50Ms).toBeGreaterThanOrEqual(5);
    expect(mix.p50Ms).toBeLessThanOrEqual(30);
    expect(mix.p99Ms).toBeGreaterThanOrEqual(8);
    expect(mix.p99Ms).toBeLessThanOrEqual(300);
  });

  it("ignores paths with weight 0 or invalid weights", () => {
    const mix = mixturePercentiles([
      { weight: 1, ...fast },
      { weight: 0, ...slow },
      { weight: -4, ...slow },
      { weight: Number.NaN, ...slow },
    ]);
    expect(mix.p50Ms).toBeCloseTo(fast.p50Ms, 9);
    expect(mix.p99Ms).toBeCloseTo(fast.p99Ms, 9);
  });

  it("gives 0 ms when no path carries weight: nothing succeeded, so there is nothing to measure", () => {
    expect(mixturePercentiles([])).toEqual({ p50Ms: 0, p99Ms: 0 });
    expect(mixturePercentiles([{ weight: 0, ...slow }])).toEqual({ p50Ms: 0, p99Ms: 0 });
  });

  it("is deterministic", () => {
    const paths = [
      { weight: 0.3, p50Ms: 4.2, p99Ms: 17 },
      { weight: 0.7, p50Ms: 11, p99Ms: 250 },
    ];
    expect(mixturePercentiles(paths)).toEqual(mixturePercentiles(paths));
  });

  // Math.min(...own) would throw "Maximum call stack size exceeded" here.
  it("handles a very large number of paths without spreading them onto the stack", () => {
    const paths = Array.from({ length: 300_000 }, (_, i) => ({ weight: 1, p50Ms: 10 + (i % 7), p99Ms: 40 + (i % 7) }));
    const result = mixturePercentiles(paths);
    expect(result.p50Ms).toBeGreaterThanOrEqual(10);
    expect(result.p99Ms).toBeLessThanOrEqual(46);
  });
});
