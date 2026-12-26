// End-to-end latency percentiles from path latencies (ADR 0004).
//
// Percentiles do not add up: the p99 of a mix of fast and slow requests is
// not the weighted average of their p99s. So the end-to-end p50 and p99 are
// built in three steps:
//
// 1. Each path (paths.ts) gets its own p50 and p99: the sums of its nodes'
//    p50s and p99s. Summing p99s overestimates (the slowest 1% at one node
//    is rarely also the slowest 1% at the next), which we accept as a
//    deliberately conservative choice.
// 2. Each path's latency X is modelled as a SHIFTED EXPONENTIAL,
//
//      X = shift + Exp(rate),   P(X ≤ x) = 1 − e^(−rate·(x − shift))  for x ≥ shift,
//
//    fitted so that its p50 and p99 are exactly the path's p50 and p99 (see
//    `fitShiftedExponential`). The shift stands for the fixed part of the
//    latency (service times), the exponential tail for queueing.
// 3. The overall distribution is the MIX of the path distributions, each
//    weighted by its share of the completed requests:
//
//      F(x) = Σ wᵢ·Fᵢ(x) / Σ wᵢ
//
//    and the overall p50 and p99 are the x where F(x) = 0.5 and 0.99, found
//    by bisection with a fixed number of steps (deterministic).

import { positiveOrZero } from "../components/rates.ts";

/** One path's latency and how much traffic it carries. */
export interface WeightedLatency {
  /** Completed requests per second on the path (any non-negative unit works). */
  readonly weight: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
}

/**
 * A fitted shifted exponential. `rate` is per ms; Infinity means a point
 * mass at `shiftMs` (every request takes exactly that long).
 */
export interface ShiftedExponential {
  readonly shiftMs: number;
  readonly rate: number;
}

/** −ln(1 − q) for q = 0.5 and q = 0.99: an Exp(1) variable's p50 and p99. */
const LN2 = Math.log(2);
const LN100 = Math.log(100);

/**
 * Bisection steps. Each halves the bracket, so 64 steps shrink it by 2⁶⁴,
 * far below a microsecond for any realistic latency. A fixed count (rather
 * than "until close enough") keeps the result deterministic.
 */
const BISECTION_STEPS = 64;

/**
 * Fits X = shift + Exp(rate) exactly through a p50 and a p99.
 *
 * The q-quantile of X is shift + (−ln(1 − q)) / rate, so
 *
 *   p50 = shift + ln 2 / rate,   p99 = shift + ln 100 / rate.
 *
 * Subtracting: p99 − p50 = (ln 100 − ln 2) / rate, which gives
 *
 *   rate  = (ln 100 − ln 2) / (p99 − p50)
 *   shift = p50 − ln 2 / rate.
 *
 * Degenerate cases:
 *
 * - p99 ≤ p50: no spread to fit, so a point mass. p99 < p50 should never
 *   happen; the larger value (p99 = p50 is the normal case) is used, which is
 *   the conservative choice.
 * - shift < 0: the tail is so long relative to the median (p99 more than
 *   about 6.6 × p50) that the exact fit would put some latencies below 0.
 *   The shift is clamped to 0 and the rate refitted through p99 alone:
 *   rate = ln 100 / p99. The fit then keeps the path's p99 exactly but
 *   overstates its p50 (p99 · ln 2 / ln 100 is above the given p50). Its
 *   tail above the 0.99 level is shorter than the exact shape's would be, so
 *   the mix's p99 is not guaranteed to be conservative; the effect on the
 *   mix is usually small.
 *
 * Inputs that are negative or not finite are treated as 0.
 */
export function fitShiftedExponential(p50Ms: number, p99Ms: number): ShiftedExponential {
  const p50 = positiveOrZero(p50Ms);
  const p99 = positiveOrZero(p99Ms);
  if (!(p99 > p50)) return { shiftMs: Math.max(p50, p99), rate: Infinity };

  const rate = (LN100 - LN2) / (p99 - p50);
  const shiftMs = p50 - LN2 / rate;
  if (shiftMs >= 0) return { shiftMs, rate };
  return { shiftMs: 0, rate: LN100 / p99 };
}

/** P(X ≤ x) for a fitted shifted exponential. */
export function shiftedExponentialCdf(fit: ShiftedExponential, x: number): number {
  if (x < fit.shiftMs) return 0;
  if (fit.rate === Infinity) return 1;
  return 1 - Math.exp(-fit.rate * (x - fit.shiftMs));
}

/** The q-quantile of a fitted shifted exponential, for q in [0, 1). */
export function shiftedExponentialQuantile(fit: ShiftedExponential, q: number): number {
  if (fit.rate === Infinity) return fit.shiftMs;
  return fit.shiftMs - Math.log(1 - q) / fit.rate;
}

/**
 * The p50 and p99 of the mix of paths, weighted by `weight`.
 *
 * Paths with weight 0 (or a negative or invalid weight) are left out. When
 * no path carries any weight, no request succeeded, so there is no latency
 * to measure; the result is then 0 ms for both. Callers should read that
 * together with the error rate (which is 1 when everything failed), not as
 * "instant".
 */
export function mixturePercentiles(paths: readonly WeightedLatency[]): { p50Ms: number; p99Ms: number } {
  const parts = paths
    .map((path) => ({ weight: positiveOrZero(path.weight), fit: fitShiftedExponential(path.p50Ms, path.p99Ms) }))
    .filter((part) => part.weight > 0);
  const totalWeight = parts.reduce((acc, part) => acc + part.weight, 0);
  if (parts.length === 0 || !Number.isFinite(totalWeight)) return { p50Ms: 0, p99Ms: 0 };

  /** The mixed CDF: F(x) = Σ wᵢ·Fᵢ(x) / Σ wᵢ. */
  const cdf = (x: number): number =>
    parts.reduce((acc, part) => acc + part.weight * shiftedExponentialCdf(part.fit, x), 0) / totalWeight;

  /**
   * The smallest x with F(x) ≥ q.
   *
   * The bracket: the mix's q-quantile always lies between the smallest and
   * the largest of the paths' own q-quantiles. Below the smallest, every Fᵢ
   * is under q, so their weighted average is too; at the largest, every Fᵢ
   * is at least q, so their average is too. That bracket is tighter than any
   * guessed upper bound, and a single path (or identical paths) gives a
   * bracket of width 0, so its own percentile comes back exactly.
   *
   * Each step keeps the invariant F(lo) < q ≤ F(hi) (or lo = hi), and the
   * answer is hi.
   */
  const quantile = (q: number): number => {
    // A plain loop, not Math.min(...own): spreading a large array overflows the stack.
    let lo = Infinity;
    let hi = -Infinity;
    for (const part of parts) {
      const own = shiftedExponentialQuantile(part.fit, q);
      lo = Math.min(lo, own);
      hi = Math.max(hi, own);
    }
    if (cdf(lo) >= q) return lo;
    for (let i = 0; i < BISECTION_STEPS; i++) {
      const mid = (lo + hi) / 2;
      if (cdf(mid) >= q) hi = mid;
      else lo = mid;
    }
    return hi;
  };

  return { p50Ms: quantile(0.5), p99Ms: quantile(0.99) };
}
