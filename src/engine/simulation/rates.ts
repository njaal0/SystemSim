// Arithmetic on per-class rates, used when the core adds up and splits
// traffic. The basic helpers (ZERO_RATES, totalRate, ...) live in
// components/rates.ts; these are the extra ones the core needs.

import { ZERO_RATES } from "../components/rates.ts";
import type { Rates } from "../components/types.ts";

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
