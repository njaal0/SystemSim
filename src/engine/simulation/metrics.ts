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

export interface TickMetrics {
  /** The tick these metrics describe. */
  readonly tick: number;
  /** User traffic entering the system, after the traffic multiplier. */
  readonly offeredRps: { readonly total: number; readonly read: number; readonly write: number };
  /** Requests that finished successfully: the sum over nodes of served − forwarded. */
  readonly completedRps: number;
  /** User-facing failures: failures that no one will retry. */
  readonly failedRps: number;
  /** Retries that reached their target this tick. */
  readonly retryRps: number;
  /** Per node, by node id. */
  readonly nodes: Readonly<Record<string, NodeMetrics>>;
}
