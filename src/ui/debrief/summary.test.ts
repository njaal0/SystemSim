import { describe, expect, it } from "vitest";

import type { TickEvent, TickMetrics } from "../../engine/index.ts";
import { LATENCY_TARGET_MS } from "../../scenarios/index.ts";
import { runScenario, scenarioData } from "../testRuns.ts";
import { runWithoutChoices } from "./baseline.ts";
import { summariseRun } from "./summary.ts";

interface TickInput {
  readonly offered?: number;
  readonly completed?: number;
  readonly failed?: number;
  readonly p99?: number;
  readonly cost?: number;
  readonly events?: readonly TickEvent[];
}

/** A hand-made tick with only the fields the summary reads filled in. */
function tick(index: number, { offered = 100, completed = 100, failed = 0, p99 = 100, cost = 300, events = [] }: TickInput): TickMetrics {
  return {
    tick: index,
    offeredRps: { total: offered, read: offered, write: 0 },
    completedRps: completed,
    failedRps: failed,
    retryRps: 0,
    pendingRetryRps: 0,
    errorRate: completed + failed === 0 ? 0 : failed / (completed + failed),
    latency: { p50Ms: p99 / 2, p99Ms: p99 },
    paths: [],
    monthlyCostUsd: cost,
    nodes: {},
    edges: [],
    events,
  };
}

function history(...inputs: TickInput[]): TickMetrics[] {
  return inputs.map((input, index) => tick(index, input));
}

describe("summariseRun", () => {
  it("summarises an empty history without numbers it does not have", () => {
    expect(summariseRun([], 500)).toEqual({
      ticks: 0,
      choices: [],
      failedRequests: 0,
      ticksOverTarget: 0,
      shareOverTarget: 0,
      highestP99Ms: null,
      finalMonthlyCostUsd: null,
    });
  });

  it("adds up failed requests at one second per tick, rounded to a whole number", () => {
    const summary = summariseRun(history({ failed: 10.4 }, { failed: 0 }, { failed: 20.3 }), 500);

    expect(summary.failedRequests).toBe(31);
  });

  it("treats the engine's tiny residues as no failures", () => {
    const summary = summariseRun(history({ failed: 1e-16 }, { failed: 4e-10 }, { failed: 2.8e-21 }), 500);

    expect(summary.failedRequests).toBe(0);
  });

  it("leaves residues out of the sum, so they cannot tip the rounding", () => {
    const summary = summariseRun(history({ failed: 0.4999999999 }, { failed: 4e-10 }), 500);

    expect(summary.failedRequests).toBe(0);
  });

  it("counts ticks whose p99 is over the target, not those exactly at it", () => {
    const summary = summariseRun(history({ p99: 499 }, { p99: 500 }, { p99: 501 }, { p99: 2000 }), 500);

    expect(summary.ticksOverTarget).toBe(2);
    expect(summary.shareOverTarget).toBe(0.5);
  });

  it("counts a tick with traffic but nothing completed as over the target, and leaves it out of the highest p99", () => {
    // The engine reports a p99 of 0 when nothing completed.
    const summary = summariseRun(history({ p99: 300 }, { completed: 0, failed: 100, p99: 0 }, { completed: 1e-12, p99: 0 }), 500);

    expect(summary.ticksOverTarget).toBe(2);
    expect(summary.highestP99Ms).toBe(300);
  });

  it("counts a tick with no traffic at all as within the target", () => {
    const summary = summariseRun(history({ offered: 0, completed: 0, p99: 0 }), 500);

    expect(summary.ticksOverTarget).toBe(0);
    expect(summary.highestP99Ms).toBeNull();
  });

  it("takes the highest p99 over ticks with completions, and the cost at the last tick", () => {
    const summary = summariseRun(history({ p99: 120, cost: 300 }, { p99: 900, cost: 450 }, { p99: 200, cost: 410 }), 500);

    expect(summary.highestP99Ms).toBe(900);
    expect(summary.finalMonthlyCostUsd).toBe(410);
  });

  it("lists each choice with its tick and the notes that follow it, not notes after an incident", () => {
    const summary = summariseRun(
      history(
        {},
        {
          events: [
            { kind: "choice", text: "Add a cache" },
            { kind: "note", text: "Data can be stale." },
            { kind: "note", text: "It costs more." },
            { kind: "choice", text: "Add an app server" },
          ],
        },
        { events: [{ kind: "incident", text: "Cache crashes" }, { kind: "note", text: "stray" }] },
        { events: [{ kind: "rejected", text: "Not available" }, { kind: "choice", text: "Upgrade the database server" }, { kind: "note", text: "Bigger." }] },
      ),
      500,
    );

    expect(summary.choices).toEqual([
      { tick: 1, label: "Add a cache", notes: ["Data can be stale.", "It costs more."] },
      { tick: 1, label: "Add an app server", notes: [] },
      { tick: 3, label: "Upgrade the database server", notes: ["Bigger."] },
    ]);
  });

  it("stops a choice's notes at an incident or a rejection in the same tick", () => {
    const summary = summariseRun(
      history(
        {
          events: [
            { kind: "choice", text: "Add a cache" },
            { kind: "note", text: "Data can be stale." },
            { kind: "incident", text: "Cache crashes" },
            { kind: "note", text: "About the incident." },
          ],
        },
        {
          events: [
            { kind: "choice", text: "Add an app server" },
            { kind: "rejected", text: "Not available" },
            { kind: "note", text: "About the rejection." },
          ],
        },
      ),
      500,
    );

    expect(summary.choices.map((choice) => choice.notes)).toEqual([["Data can be stale."], []]);
  });

  describe("through the real engine (Cold cache)", () => {
    const replica = [{ type: "choose", choiceId: "addReadReplica" }];

    it("records a read replica added at tick 30 with its notes, over the whole run", () => {
      const summary = summariseRun(runScenario("cold-cache", 300, replica, 30).history, LATENCY_TARGET_MS);

      expect(summary.ticks).toBe(300);
      expect(summary.choices).toHaveLength(1);
      expect(summary.choices[0]).toMatchObject({ tick: 30, label: "Add a read replica" });
      expect(summary.choices[0]?.notes.length).toBeGreaterThan(0);
      expect(summary.ticksOverTarget).toBeGreaterThan(0);
      expect(summary.highestP99Ms).toBeGreaterThan(LATENCY_TARGET_MS);
    });

    it("gives the no-choice run, played through handle, the same numbers as runScenario with no actions", () => {
      const viaBaseline = runWithoutChoices(scenarioData("cold-cache"));
      const viaTestRuns = runScenario("cold-cache", 300).history;

      expect(viaBaseline).toEqual(viaTestRuns);
      const summary = summariseRun(viaTestRuns, LATENCY_TARGET_MS);
      expect(summary.choices).toEqual([]);
      expect(summary.failedRequests).toBeGreaterThan(0);
    });
  });
});
