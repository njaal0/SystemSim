import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { TickMetrics } from "../../engine/index.ts";
import { rankingWordsIn } from "../debrief/rankingWords.ts";
import { runScenario } from "../testRuns.ts";
import { StatTiles } from "./StatTiles.tsx";

const realTick = runScenario("cold-cache", 1).metrics;
function tick(overrides: Partial<TickMetrics>): TickMetrics {
  if (realTick === undefined) throw new Error("no tick ran");
  return { ...realTick, ...overrides };
}

const steady = tick({
  offeredRps: { total: 1000, read: 900, write: 100 },
  completedRps: 990,
  failedRps: 10,
  errorRate: 0.01,
  latency: { p50Ms: 40, p99Ms: 180 },
  monthlyCostUsd: 414,
});

/** Each tile as [label, value, detail], read the way a screen reader pairs them. */
function tileTexts(): string[][] {
  const region = screen.getByRole("region", { name: "Latest tick" });
  return [...region.querySelectorAll(".stat-tile")].map((tile) =>
    [...tile.querySelectorAll("dt, dd")].map((cell) => cell.textContent),
  );
}

describe("StatTiles", () => {
  it("is a section named Latest tick with a description list", () => {
    render(<StatTiles latest={steady} latencyTargetMs={500} />);
    const region = screen.getByRole("region", { name: "Latest tick" });
    expect(within(region).getAllByRole("term").map((term) => term.textContent)).toEqual([
      "p99 latency",
      "Error rate",
      "Throughput",
      "Monthly cost",
    ]);
    expect(region.querySelector("[aria-live]")).toBeNull();
  });

  it("shows – before the first tick, without units", () => {
    render(<StatTiles latest={undefined} latencyTargetMs={500} />);
    expect(tileTexts()).toEqual([
      ["p99 latency", "–", "target 500 ms"],
      ["Error rate", "–", "of finished requests"],
      ["Throughput", "–", "of – offered"],
      ["Monthly cost", "–", "illustrative, USD"],
    ]);
  });

  it("shows the latest values with their units", () => {
    render(<StatTiles latest={steady} latencyTargetMs={500} />);
    expect(tileTexts()).toEqual([
      ["p99 latency", "180 ms", "target 500 ms"],
      ["Error rate", "1 %", "of finished requests failed"],
      ["Throughput", "990 rps", "of 1,000 offered"],
      ["Monthly cost", "$414 a month", "illustrative, USD"],
    ]);
  });

  it("marks warnings with text as well as a status", () => {
    const slow = tick({ ...steady, latency: { p50Ms: 900, p99Ms: 3008 } });
    const { container } = render(<StatTiles latest={slow} latencyTargetMs={500} />);
    const warnings = [...container.querySelectorAll('.stat-tile[data-status="warning"]')];
    expect(warnings.map((tile) => tile.querySelector(".stat-tile__detail")?.textContent)).toEqual([
      "over the 500 ms target",
      "of finished requests failed",
    ]);
    expect(screen.getByText("3,008")).toBeTruthy();
  });

  it("shows – for latency, with a warning, when nothing completed", () => {
    const outage = tick({
      ...steady,
      completedRps: 0,
      failedRps: 0,
      pendingRetryRps: 800,
      errorRate: 0,
      latency: { p50Ms: 0, p99Ms: 0 },
    });
    const { container } = render(<StatTiles latest={outage} latencyTargetMs={500} />);
    expect(tileTexts()[0]).toEqual(["p99 latency", "–", "nothing completed: over the 500 ms target"]);
    expect(tileTexts()[1]).toEqual(["Error rate", "–", "nothing finished; 800 rps waiting to retry"]);
    expect(container.querySelector('[data-stat="latency"]')?.getAttribute("data-status")).toBe("warning");
    expect(container.querySelector('[data-stat="errorRate"]')?.getAttribute("data-status")).toBe("normal");
  });

  it("uses no ranking words, whatever the run", () => {
    const runs = [undefined, steady, runScenario("cold-cache", 120).metrics, runScenario("growing-pains", 600).metrics];
    for (const latest of runs) {
      const { container, unmount } = render(<StatTiles latest={latest} latencyTargetMs={500} />);
      expect(rankingWordsIn(container.textContent)).toEqual([]);
      unmount();
    }
  });
});
