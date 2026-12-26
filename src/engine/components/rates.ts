// Small helpers for per-class rates.

import type { Rates } from "./types.ts";

/** No traffic. */
export const ZERO_RATES: Rates = { read: 0, write: 0 };

/** Returns x if it is a finite number above 0, otherwise 0. */
export function positiveOrZero(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

/** Both classes with invalid values (NaN, negative, Infinity) replaced by 0. */
export function cleanRates(rates: Rates): Rates {
  return { read: positiveOrZero(rates.read), write: positiveOrZero(rates.write) };
}

/** read + write. */
export function totalRate(rates: Rates): number {
  return rates.read + rates.write;
}

/** Splits a total between the classes: `readShare` of it to reads, the rest to writes. */
export function splitRate(total: number, readShare: number): Rates {
  return { read: total * readShare, write: total * (1 - readShare) };
}

/**
 * x clamped into [0, 1]. NaN, undefined (a field missing after a JSON round
 * trip) and negative values give 0; values above 1, including Infinity, give 1.
 */
export function clampUnit(x: number): number {
  return x > 0 ? Math.min(1, x) : 0;
}
