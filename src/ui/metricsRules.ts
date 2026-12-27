// The one place the UI decides that nothing completed, or nothing finished, in
// a tick. The graphs (charts/chartData.ts), the run summary
// (debrief/summary.ts) and the stat tiles (stats/stats.ts) all use these, so
// they never disagree about the same tick.
//
// The engine reports 0 ms latency when nothing completed and a 0% error rate
// when nothing finished; shown as numbers, both would look healthy at the
// worst moment. Rates below NEGLIGIBLE_RPS are rounding residue and count as
// nothing.

import type { TickMetrics } from "../engine/index.ts";
import { NEGLIGIBLE_RPS } from "./format.ts";

/** Whether any request completed successfully in the tick, so its latency means something. */
export function hasCompleted(metrics: TickMetrics): boolean {
  return metrics.completedRps >= NEGLIGIBLE_RPS;
}

/** Whether any request finished (completed or failed) in the tick, so its error rate means something. */
export function hasFinished(metrics: TickMetrics): boolean {
  return metrics.completedRps + metrics.failedRps >= NEGLIGIBLE_RPS;
}
