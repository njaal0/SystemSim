// How the debrief writes a run summary's numbers. Plain figures with units:
// no signs, arrows or differences, so nothing reads as a verdict. The number
// formats themselves are shared with the rest of the page (../format.ts).

import { formatCount, formatDollars } from "../format.ts";
import type { RunSummary } from "./summary.ts";

export { formatCount };

/** "139 of 300 (46%)"; a share that rounds to 0% but is not 0 is "<1%". */
export function formatTicksOverTarget(summary: RunSummary): string {
  const { ticksOverTarget, ticks, shareOverTarget } = summary;
  const percent = shareOverTarget > 0 && shareOverTarget < 0.005 ? "<1%" : `${formatCount(shareOverTarget * 100)}%`;
  return `${formatCount(ticksOverTarget)} of ${formatCount(ticks)} (${percent})`;
}

/** "3,008 ms", or a sentence when nothing completed. */
export function formatHighestP99(summary: RunSummary): string {
  return summary.highestP99Ms === null ? "Nothing completed" : `${formatCount(summary.highestP99Ms)} ms`;
}

/** "$414 a month", or "–" for an empty run. */
export function formatMonthlyCost(summary: RunSummary): string {
  return summary.finalMonthlyCostUsd === null ? "–" : `${formatDollars(summary.finalMonthlyCostUsd)} a month`;
}
