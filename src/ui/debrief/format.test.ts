import { describe, expect, it } from "vitest";

import { formatCount } from "../format.ts";
import { formatHighestP99, formatMonthlyCost, formatTicksOverTarget } from "./format.ts";
import type { RunSummary } from "./summary.ts";

const summary: RunSummary = {
  ticks: 300,
  choices: [],
  failedRequests: 26962,
  ticksOverTarget: 139,
  shareOverTarget: 139 / 300,
  highestP99Ms: 3007.56,
  finalMonthlyCostUsd: 414,
};

describe("debrief formats", () => {
  it("writes plain figures with units", () => {
    expect(formatCount(summary.failedRequests)).toBe("26,962");
    expect(formatTicksOverTarget(summary)).toBe("139 of 300 (46%)");
    expect(formatHighestP99(summary)).toBe("3,008 ms");
    expect(formatMonthlyCost(summary)).toBe("$414 a month");
  });

  it("writes a share that rounds to 0% but is not 0 as <1%", () => {
    expect(formatTicksOverTarget({ ...summary, ticks: 600, ticksOverTarget: 1, shareOverTarget: 1 / 600 })).toBe(
      "1 of 600 (<1%)",
    );
    expect(formatTicksOverTarget({ ...summary, ticksOverTarget: 0, shareOverTarget: 0 })).toBe("0 of 300 (0%)");
  });

  it("says so when nothing completed or there is no tick", () => {
    expect(formatHighestP99({ ...summary, highestP99Ms: null })).toBe("Nothing completed");
    expect(formatMonthlyCost({ ...summary, finalMonthlyCostUsd: null })).toBe("–");
  });
});
