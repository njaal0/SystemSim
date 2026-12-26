// What one tick reports. All rates are in requests per second.
//
// Kept minimal for now: end-to-end latency, error rate and cost come later
// (task 8).

import type { ComponentHealth } from "../components/types.ts";

/** One node in one tick. */
export interface NodeMetrics {
  /** Everything that reached the node: forwarded from upstream, retries and (at the entry) user traffic. */
  readonly arrivalsRps: number;
  /** Requests the node handled, including those it passed on. */
  readonly servedRps: number;
  /** Requests that failed at this node, whether or not they will be retried. */
  readonly failedRps: number;
  /** The part of servedRps sent on downstream. */
  readonly forwardedRps: number;
  /** Arrivals divided by capacity, not capped. */
  readonly utilisation: number;
  /** Requests queued at the end of the tick. */
  readonly backlog: number;
  /** The node's own latency for successful requests, in ms. */
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly health: ComponentHealth;
}

/**
 * Something that happened in a tick, for the UI's event log:
 *
 * - incident: an incident fired; the text is its label.
 * - choice:   a choice was applied; the text is its label.
 * - note:     an effect of the choice just before it that the engine does
 *             not measure (shown as text, never scored), or, last, the
 *             retries in flight that the choice cut off.
 * - rejected: an incident, choice or action could not be applied; the text
 *             says why. The state is unchanged by it.
 */
export interface TickEvent {
  readonly kind: "incident" | "choice" | "note" | "rejected";
  readonly text: string;
}

export interface TickMetrics {
  /** The tick these metrics describe. */
  readonly tick: number;
  /** User traffic entering the system, after the traffic multiplier. */
  readonly offeredRps: { readonly total: number; readonly read: number; readonly write: number };
  /** Requests that finished successfully: the sum over nodes of served − forwarded. */
  readonly completedRps: number;
  /**
   * User-facing failures: failures that no one will retry. Includes retries
   * that were in flight on an edge removed this tick (operations.ts).
   */
  readonly failedRps: number;
  /** Retries that reached their target this tick. */
  readonly retryRps: number;
  /** Per node, by node id. */
  readonly nodes: Readonly<Record<string, NodeMetrics>>;
  /** What happened this tick, in order: incidents first, then actions. */
  readonly events: readonly TickEvent[];
}
