import { describe, expect, it } from "vitest";

import { formatCount, formatDollars, formatRate, formatRps } from "./format.ts";

describe("count and dollar formats", () => {
  it("writes whole numbers with thousands separators", () => {
    expect(formatCount(26962)).toBe("26,962");
    expect(formatCount(3007.56)).toBe("3,008");
  });

  it("writes whole US dollars", () => {
    expect(formatDollars(414.3)).toBe("$414");
    expect(formatDollars(12_345)).toBe("$12,345");
  });
});

describe("rate formats", () => {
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

  it("prints <0.1 below 0.05 and a number from 0.05", () => {
    expect(formatRate(0.049)).toBe("<0.1");
    expect(formatRate(0.05)).toBe("0.1");
  });
});
