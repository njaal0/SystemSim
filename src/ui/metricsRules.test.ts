import { describe, expect, it } from "vitest";

import type { TickMetrics } from "../engine/index.ts";
import { NEGLIGIBLE_RPS } from "./format.ts";
import { hasCompleted, hasFinished } from "./metricsRules.ts";
import { runScenario } from "./testRuns.ts";

/** A real tick from Cold cache, with the rates a test cares about replaced. */
const realTick = runScenario("cold-cache", 1).metrics;
function tick(completedRps: number, failedRps: number): TickMetrics {
  if (realTick === undefined) throw new Error("no tick ran");
  return { ...realTick, completedRps, failedRps };
}

describe("hasCompleted", () => {
  it("is true when requests completed, from NEGLIGIBLE_RPS up", () => {
    expect(hasCompleted(tick(990, 10))).toBe(true);
    expect(hasCompleted(tick(NEGLIGIBLE_RPS, 0))).toBe(true);
  });

  it("is false when nothing completed, counting rounding residue as nothing", () => {
    expect(hasCompleted(tick(0, 1000))).toBe(false);
    expect(hasCompleted(tick(1e-16, 0))).toBe(false);
  });
});

describe("hasFinished", () => {
  it("counts failures as finished", () => {
    expect(hasFinished(tick(0, 1000))).toBe(true);
    expect(hasFinished(tick(990, 0))).toBe(true);
  });

  it("is false when nothing completed or failed, counting rounding residue as nothing", () => {
    expect(hasFinished(tick(0, 0))).toBe(false);
    expect(hasFinished(tick(1e-16, 1e-16))).toBe(false);
  });
});
