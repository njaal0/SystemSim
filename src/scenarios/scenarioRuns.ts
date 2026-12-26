// Test-only helpers shared by scenarios.test.ts and
// scenarios.calibration.test.ts. Not imported by the scenario list or the UI.
//
// A run drives a scenario through `handle()`, exactly as the UI will: load,
// step to the tick where a choice is made, step with the choice, then step to
// the end. Runs are memoised, so each one is simulated once per test file,
// lazily, inside the first test that needs it (a failure then shows up as
// that named test, not as a collection error).

import { handle, type EngineState, type NodeMetrics, type TickMetrics } from "../engine";
import { LATENCY_TARGET_MS } from "./index.ts";

/**
 * Loads `scenario` and runs it to the end. The choices, if any, are made at
 * `atTick`, in the order given. Throws if anything comes back as an error or
 * a rejected event, or if a choice is not recorded on its tick.
 */
function simulate(scenario: unknown, choices: readonly string[], atTick: number): TickMetrics[] {
  const loaded = handle(null, { type: "load", scenario });
  for (const event of loaded.events) {
    if (event.type === "error") throw new Error(`load failed: ${event.message}`);
  }
  let engine: EngineState | null = loaded.engine;
  const metrics: TickMetrics[] = [];

  const stepOnce = (ticks: number, actions: unknown[] = []): boolean => {
    const result = handle(engine, { type: "step", ticks, actions });
    engine = result.engine;
    let finished = false;
    for (const event of result.events) {
      if (event.type === "error") throw new Error(`step failed: ${event.message}`);
      if (event.type === "ticked") metrics.push(...event.metrics);
      if (event.type === "finished") finished = true;
    }
    return finished;
  };

  const actions = choices.map((choiceId) => ({ type: "choose", choiceId }));
  if (actions.length > 0) {
    stepOnce(atTick);
    stepOnce(1, actions);
  }
  while (!stepOnce(600)) {
    // Steps until the run is finished.
  }

  const rejected = metrics.flatMap((m) => m.events).filter((e) => e.kind === "rejected");
  if (rejected.length > 0) throw new Error(`rejected: ${JSON.stringify(rejected)}`);
  if (actions.length > 0) {
    const made = metrics[atTick]?.events.filter((e) => e.kind === "choice") ?? [];
    if (made.length !== actions.length) throw new Error(`expected ${actions.length} choices at tick ${atTick}`);
  }
  return metrics;
}

const memo = new Map<string, TickMetrics[]>();

/** `simulate`, memoised on the scenario id, the choices and the tick. */
export function run(scenario: { id: string }, choices: readonly string[] = [], atTick = 0): TickMetrics[] {
  const key = `${scenario.id}|${choices.join("+")}|${choices.length > 0 ? atTick : "-"}`;
  let metrics = memo.get(key);
  if (metrics === undefined) {
    metrics = simulate(scenario, choices, atTick);
    memo.set(key, metrics);
  }
  return metrics;
}

/**
 * What a run looked like to visitors. In Growing pains each tick stands for
 * one representative second of a longer period (six months in 600 ticks), so
 * the rate-based measures (ticks over target, mean error rate) are the
 * primary ones; summed failures are only "request-seconds".
 */
export interface Outcome {
  /** Ticks in which the end-to-end p99 is above LATENCY_TARGET_MS. */
  ticksP99OverTarget: number;
  /** Mean of the per-tick end-to-end error rate over the run. */
  meanErrorRate: number;
  /**
   * Sum of failedRps over all ticks. Failed requests where a tick is a real
   * second (Cold cache); a relative measure only where time is compressed.
   */
  failedRequestSeconds: number;
  /** Illustrative monthly cost at the last tick, in USD. */
  finalCostUsd: number;
  /** Highest database utilisation in any tick (not capped). */
  peakDbUtilisation: number;
}

export function outcome(metrics: readonly TickMetrics[]): Outcome {
  return {
    ticksP99OverTarget: metrics.filter((m) => m.latency.p99Ms > LATENCY_TARGET_MS).length,
    meanErrorRate: sum(metrics.map((m) => m.errorRate)) / metrics.length,
    failedRequestSeconds: sum(metrics.map((m) => m.failedRps)),
    finalCostUsd: metrics.at(-1)?.monthlyCostUsd ?? Number.NaN,
    peakDbUtilisation: Math.max(...metrics.map((m) => db(m).utilisation)),
  };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

export function db(m: TickMetrics): NodeMetrics {
  const node = m.nodes["db"];
  if (node === undefined) throw new Error(`tick ${m.tick} has no db node`);
  return node;
}

export function at(metrics: readonly TickMetrics[], tick: number): TickMetrics {
  const m = metrics[tick];
  if (m?.tick !== tick) throw new Error(`no metrics for tick ${tick}`);
  return m;
}

/** First tick that satisfies `test`, or -1. */
export function firstTick(metrics: readonly TickMetrics[], test: (m: TickMetrics) => boolean): number {
  return metrics.find(test)?.tick ?? -1;
}

/** What a visitor notices: end-to-end p99 over target, or more than 1% errors. */
export function looksWrong(m: TickMetrics): boolean {
  return m.latency.p99Ms > LATENCY_TARGET_MS || m.errorRate > 0.01;
}

/** One row per run, for the calibration snapshots. */
export function table(rows: ReadonlyArray<[string, Outcome]>): string {
  const lines = rows.map(([name, o]) =>
    [
      name.padEnd(22),
      String(o.ticksP99OverTarget).padStart(9),
      o.meanErrorRate.toFixed(3).padStart(8),
      String(Math.round(o.failedRequestSeconds)).padStart(10),
      String(Math.round(o.finalCostUsd)).padStart(5),
      o.peakDbUtilisation.toFixed(2).padStart(7),
    ].join(" "),
  );
  const header = `${"run".padEnd(22)} p99>${LATENCY_TARGET_MS}ms mean-err fail-req-s cost$ db-util`;
  return [header, ...lines].join("\n");
}
