// Retries (ADR 0002 item 8), in the fluid model.
//
// An edge `from → to` may have `retries` R between 0 and 5: when `to` fails
// a request, `from` sends it again, up to R more times. Traffic on such an
// edge is tracked by attempt number:
//
//   attempt 0       the first try: what `from` forwards along the edge
//   attempt 1 to R  retries
//
// Each tick, the failures of attempt i are sent again as attempt i + 1 and
// reach `to` in the NEXT tick (the tick after the failure is detected, which
// for a request that sat in a queue is later than one tick after it was
// sent), if i < R. The failures of attempt R are
// final. This one-tick delay keeps every tick acyclic (ADR 0002 item 2).
//
// Simplifications:
//
// - A retry goes straight to `to`; it does not pass through `from` again,
//   so `from`'s own servers never see the retry load. Like the rest of the
//   model, `from` holds no resources while it waits (ADR 0002, consequences).
// - Retries on an edge react only to failures at that edge's `to` node. A
//   failure further downstream does not travel back up: `to` already counted
//   the request as served and forwarded it. So layered retries (3 retries at
//   each of two hops making 3 × 3 attempts) are not modelled.
// - Every failure is retried: there is no retry probability and no backoff.
//   Retries arrive one tick (one second) later, all at once.
//
// Which arrivals failed? A component reports only how much failed in total
// per class, not which upstream sent it. We assume the node fails the same
// share of every stream arriving there this tick (see `failedShare`).

import { ZERO_RATES } from "../components/rates.ts";
import type { Rates } from "../components/types.ts";
import { multiplyRates, sumRates } from "./rates.ts";
import type { EdgeState } from "./state.ts";

/**
 * The share of this tick's arrivals that failed, per class:
 *
 *   share.c = failed.c / arrivals.c     (0 when nothing arrived)
 *
 * Every stream arriving at the node (each edge and each attempt) is assumed
 * to fail this same share.
 *
 * Why divide by this tick's arrivals, and not by arrivals plus the backlog
 * the node started with? Some of this tick's failures are requests queued in
 * earlier ticks. In a steady state the queue's mix of senders is the same as
 * the arrivals', so blaming the failures on this tick's arrivals, in
 * proportion, puts the right amount on each stream. Including the backlog in
 * the divisor would instead leave the failures of queued requests unclaimed
 * and, in a sustained overload with a long timeout, understate retries
 * several times over.
 *
 * The share is NOT capped at 1. It goes above 1 when more fails than arrived:
 * a backlog expiring after a capacity drop, or a node going down with
 * requests queued. Those are exactly the moments an incident starts, and the
 * queued requests came from the same streams, so a stream gets more retries
 * than it delivered this tick. Capping would turn that queued traffic into
 * user-facing failures and under-count retries at every incident onset.
 *
 * Conservation still holds: the streams on incoming edges are part of the
 * arrivals, so the retries scheduled are at most share × arrivals = failed.
 *
 * When nothing of a class arrived this tick, the share is 0: any failures of
 * that class (old backlog timing out) are all user-facing, because there is
 * no stream this tick to attribute them to.
 */
export function failedShare(arrivals: Rates, failed: Rates): Rates {
  return { read: shareOf(failed.read, arrivals.read), write: shareOf(failed.write, arrivals.write) };
}

/**
 * part / whole, or 0 when that is not a finite number. Arrivals so tiny that
 * the division overflows would otherwise give Infinity, and Infinity × 0 =
 * NaN would poison the state for good. Treating the share as 0 makes those
 * failures user-facing, which still conserves requests.
 */
function shareOf(part: number, whole: number): number {
  if (!(whole > 0)) return 0;
  const share = part / whole;
  return Number.isFinite(share) ? share : 0;
}

/** All retries due at an edge's `to` node this tick, every attempt together. */
export function retriesDue(edge: EdgeState): Rates {
  return sumRates(edge.retriesInFlight);
}

/**
 * The retries an edge sends in the next tick.
 *
 * This tick the edge carried `firstAttempt` (attempt 0) plus the retries in
 * `edge.retriesInFlight` (attempts 1 to R). Of each attempt i, the share
 * `share` failed at `to`. For i < R those failures become attempt i + 1. The
 * result is always R long: index k holds attempt k + 1.
 */
export function scheduleRetries(edge: EdgeState, firstAttempt: Rates, share: Rates): Rates[] {
  const attempts = [firstAttempt, ...edge.retriesInFlight];
  return Array.from({ length: edge.retries }, (_, i) => multiplyRates(attempts[i] ?? ZERO_RATES, share));
}
