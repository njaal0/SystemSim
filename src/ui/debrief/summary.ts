// The numbers the debrief shows for one run, computed from the run's metrics
// history (one TickMetrics per tick, in order). Pure: no React, no engine call.
//
// It describes a run; it never judges one. There is no score: the debrief puts
// two summaries side by side and leaves the comparison to the visitor.
//
// Definitions:
// - Failed requests: Σ failedRps × 1 s over the ticks (each tick is one
//   second of traffic), rounded to a whole number. These are user-facing
//   failures, the ones no one retries. The engine's fluid model can leave a
//   residue such as 1e-16 where the answer is zero, so per-tick rates below
//   NEGLIGIBLE_RPS (../format.ts) count as 0.
// - Ticks over target: ticks whose end-to-end p99 was over the latency
//   target, plus ticks where requests were offered but none completed
//   (hasCompleted in ../metricsRules.ts, shared with the graphs). The
//   engine reports a p99 of 0 when nothing completed, but nobody got a timely
//   answer in such a tick, so it counts as over. A tick with no traffic at
//   all counts as within the target (no scenario has one).
// - Highest p99: the highest end-to-end p99 over the ticks where something
//   completed, or null if nothing ever did.
// - Final monthly cost: the illustrative monthly cost at the last tick.
// - Choices: each "choice" event with its tick, and the "note" events that
//   follow it in the same tick (the engine emits a choice's label, then its
//   notes: the trade-offs it does not measure).

import type { TickMetrics } from "../../engine/index.ts";
import { NEGLIGIBLE_RPS } from "../format.ts";
import { hasCompleted } from "../metricsRules.ts";

export interface ChoiceMade {
  readonly tick: number;
  readonly label: string;
  /** The choice's written trade-offs, in the engine's order. */
  readonly notes: readonly string[];
}

export interface RunSummary {
  /** Ticks in the history. */
  readonly ticks: number;
  readonly choices: readonly ChoiceMade[];
  /** User-facing failed requests over the run, rounded to a whole number. */
  readonly failedRequests: number;
  /** Ticks over the latency target (see the definitions above). */
  readonly ticksOverTarget: number;
  /** ticksOverTarget / ticks, from 0 to 1; 0 for an empty history. */
  readonly shareOverTarget: number;
  /** The highest p99 in ms over ticks with completions, or null if none completed. */
  readonly highestP99Ms: number | null;
  /** Illustrative monthly cost in US dollars at the last tick, or null for an empty history. */
  readonly finalMonthlyCostUsd: number | null;
}

/** Summarises a run's history against a latency target in ms. */
export function summariseRun(history: readonly TickMetrics[], latencyTargetMs: number): RunSummary {
  let failed = 0;
  let ticksOverTarget = 0;
  let highestP99Ms: number | null = null;

  for (const tick of history) {
    if (tick.failedRps >= NEGLIGIBLE_RPS) failed += tick.failedRps;

    if (hasCompleted(tick)) {
      highestP99Ms = Math.max(highestP99Ms ?? 0, tick.latency.p99Ms);
      if (tick.latency.p99Ms > latencyTargetMs) ticksOverTarget++;
    } else if (tick.offeredRps.total >= NEGLIGIBLE_RPS) {
      ticksOverTarget++;
    }
  }

  return {
    ticks: history.length,
    choices: choicesMade(history),
    failedRequests: Math.round(failed),
    ticksOverTarget,
    shareOverTarget: history.length === 0 ? 0 : ticksOverTarget / history.length,
    highestP99Ms,
    finalMonthlyCostUsd: history.at(-1)?.monthlyCostUsd ?? null,
  };
}

/** Each applied choice with its tick and the notes that follow it. */
function choicesMade(history: readonly TickMetrics[]): ChoiceMade[] {
  const choices: ChoiceMade[] = [];
  for (const tick of history) {
    let current: { tick: number; label: string; notes: string[] } | undefined;
    for (const event of tick.events) {
      if (event.kind === "choice") {
        current = { tick: tick.tick, label: event.text, notes: [] };
        choices.push(current);
      } else if (event.kind === "note" && current !== undefined) {
        current.notes.push(event.text);
      } else {
        // An incident or a rejection ends the run of notes.
        current = undefined;
      }
    }
  }
  return choices;
}
