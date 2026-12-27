import { describe, expect, it } from "vitest";

import { LATENCY_TARGET_MS } from "../../scenarios/index.ts";
import { scenarioData } from "../testRuns.ts";
import { noChoiceHistory, noChoiceSummary, runWithoutChoices } from "./baseline.ts";
import { summariseRun } from "./summary.ts";

describe("the no-choice run", () => {
  it("plays each built-in scenario to its end", () => {
    expect(runWithoutChoices(scenarioData("cold-cache"))).toHaveLength(300);
    expect(runWithoutChoices(scenarioData("growing-pains"))).toHaveLength(600);
  });

  it("is played once per scenario: the second call returns the same history object", () => {
    const data = scenarioData("cold-cache");
    const history = noChoiceHistory(data);

    expect(history).not.toBeNull();
    expect(noChoiceHistory(data)).toBe(history);

    const summary = noChoiceSummary(data, LATENCY_TARGET_MS);
    expect(summary).toEqual(summariseRun(history ?? [], LATENCY_TARGET_MS));
    expect(noChoiceSummary(data, LATENCY_TARGET_MS)).toEqual(summary);
    expect(summary?.choices).toEqual([]);
    expect(summary?.ticks).toBe(300);
  });

  it("summarises against the latency target asked for, also after the run is memoised", () => {
    const data = scenarioData("cold-cache");
    const atTarget = noChoiceSummary(data, LATENCY_TARGET_MS);
    const generous = noChoiceSummary(data, 1_000_000);

    expect(atTarget?.ticksOverTarget).toBeGreaterThan(0);
    // With a target no tick reaches, only ticks where nothing completed count.
    expect(generous?.ticksOverTarget).toBeLessThan(atTarget?.ticksOverTarget ?? 0);
    expect(generous?.failedRequests).toBe(atTarget?.failedRequests);
  });

  it("keeps each scenario's history apart", () => {
    const coldCache = noChoiceHistory(scenarioData("cold-cache"));
    const growingPains = noChoiceHistory(scenarioData("growing-pains"));

    expect(coldCache).toHaveLength(300);
    expect(growingPains).toHaveLength(600);
    expect(noChoiceHistory(scenarioData("cold-cache"))).toBe(coldCache);
    expect(noChoiceSummary(scenarioData("growing-pains"), LATENCY_TARGET_MS)?.ticks).toBe(600);
  });

  it("is null for data the engine rejects", () => {
    expect(runWithoutChoices({ id: "broken" })).toBeNull();
    expect(noChoiceSummary({ id: "broken" }, LATENCY_TARGET_MS)).toBeNull();
    expect(noChoiceSummary(undefined, LATENCY_TARGET_MS)).toBeNull();
    expect(noChoiceHistory({ id: "broken" })).toBeNull();
  });
});
