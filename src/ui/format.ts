// Number formats shared by the diagram, the graphs, the stat tiles and the run
// summary, so a number reads the same everywhere on the page.

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/**
 * Rates below this round to 0.0 at one decimal, so formatRate prints "<0.1"
 * for them rather than a misleading "0".
 */
export const SMALLEST_SHOWN_RATE = 0.05;

/**
 * Rates below this, in requests per second, are rounding residue and count as
 * 0: the engine's fluid model can leave values such as 1e-16 where the answer
 * is zero. The run summary and the graphs use it to decide that nothing
 * completed (or failed) in a tick.
 */
export const NEGLIGIBLE_RPS = 1e-9;

/**
 * A rate as a bare number, so it fits in a box, between two boxes or in a
 * legend: 1234.5 → "1,235", 0.42 → "0.4", 0.01 → "<0.1", 25400 → "25.4K".
 * Negative values (only rounding can make them) show as 0; non-finite as "–".
 */
export function formatRate(rps: number): string {
  if (!Number.isFinite(rps)) return "–";
  const rate = Math.max(0, rps);
  if (rate > 0 && rate < SMALLEST_SHOWN_RATE) return "<0.1";
  if (rate >= 10_000) return compact.format(rate);
  const digits = rate < 10 ? 1 : 0;
  return rate.toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** "1,235 rps", "<0.1 rps", "25.4K rps", or "–" when there is no number to show. */
export function formatRps(rps: number): string {
  const rate = formatRate(rps);
  return rate === "–" ? rate : `${rate} rps`;
}

/** A whole number with thousands separators: 26962 → "26,962", 3007.56 → "3,008". */
export function formatCount(count: number): string {
  return whole.format(count);
}

/** Whole US dollars: 414.3 → "$414", 12345 → "$12,345". */
export function formatDollars(usd: number): string {
  return dollars.format(usd);
}
