// How the debrief writes a run summary's numbers. Plain figures with units:
// no signs, arrows or differences, so nothing reads as a verdict.

import type { RunSummary } from "./summary.ts";

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** 26962 → "26,962". */
export function formatCount(count: number): string {
  return whole.format(count);
}

/** "139 of 300 (46%)"; a share that rounds to 0% but is not 0 is "<1%". */
export function formatTicksOverTarget(summary: RunSummary): string {
  const { ticksOverTarget, ticks, shareOverTarget } = summary;
  const percent = shareOverTarget > 0 && shareOverTarget < 0.005 ? "<1%" : `${whole.format(shareOverTarget * 100)}%`;
  return `${whole.format(ticksOverTarget)} of ${whole.format(ticks)} (${percent})`;
}

/** "3,008 ms", or a sentence when nothing completed. */
export function formatHighestP99(summary: RunSummary): string {
  return summary.highestP99Ms === null ? "Nothing completed" : `${whole.format(summary.highestP99Ms)} ms`;
}

/** "$414 a month", or "–" for an empty run. */
export function formatMonthlyCost(summary: RunSummary): string {
  return summary.finalMonthlyCostUsd === null ? "–" : `${dollars.format(summary.finalMonthlyCostUsd)} a month`;
}
