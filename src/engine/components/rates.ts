// Arithmetic on per-class rates, for the components and the core.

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

/** a + b, per class. */
export function addRates(a: Rates, b: Rates): Rates {
  return { read: a.read + b.read, write: a.write + b.write };
}

/** rates × factor, the same factor for both classes. */
export function scaleRates(rates: Rates, factor: number): Rates {
  return { read: rates.read * factor, write: rates.write * factor };
}

/** rates × shares, per class (e.g. a failure share per class). */
export function multiplyRates(rates: Rates, shares: Rates): Rates {
  return { read: rates.read * shares.read, write: rates.write * shares.write };
}

/** The sum of a list of rates. ZERO_RATES for an empty list. */
export function sumRates(list: readonly Rates[]): Rates {
  return list.reduce(addRates, ZERO_RATES);
}
