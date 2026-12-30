// What one tick reports. All rates are in requests per second.

import type { ComponentHealth, RequestClass } from "../components/types.ts";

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
  /** Share of the capacity spent on requests that had already timed out, up to 1. Only present when above 0. */
  readonly wastedShare?: number;
  /**
   * The node's own latency for successful requests, in ms, for display: the
   * read and write latencies averaged, weighted by what each class served
   * (step.ts, `displayLatency`). End-to-end latency uses the per-class
   * numbers instead.
   */
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly health: ComponentHealth;
}

/**
 * The traffic on one edge in one tick. Together with the user traffic at the
 * entry, these add up to every node's arrivals: for each node,
 *   arrivalsRps = Σ over incoming edges of (firstAttemptRps + retryRps)
 *               + (at the entry) offeredRps.total
 */
export interface EdgeMetrics {
  readonly from: string;
  readonly to: string;
  /** What `from` forwarded along this edge this tick (its equal share). */
  readonly firstAttemptRps: number;
  /** Retries that reached `to` over this edge this tick, scheduled after failures in the previous tick. */
  readonly retryRps: number;
}

/**
 * Something that happened in a tick, for the UI's event log:
 *
 * - incident: an incident fired; the text is its label. `noEffect` marks
 *             one that changed nothing.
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
  /**
   * Only on an incident whose operations were applied but left every node
   * and edge exactly as they were (e.g. "the cache is back" after the visitor
   * already restarted it). Absent otherwise. See changes.ts.
   */
  readonly noEffect?: true;
}

/**
 * One path through the graph in one tick (paths.ts, ADR 0004).
 *
 * Retried requests get their own entries (attempt ≥ 1), so the debrief can
 * say "read: lb → app → db (retried)". Their latency includes one tick
 * (tickSeconds × 1000 ms) per retry, the wait before each retry is sent. It
 * does NOT include the time the failed attempts themselves took, so it
 * still understates what a retried request sees.
 */
export interface PathMetrics {
  /** Node ids from the entry to the node where the requests complete. */
  readonly nodes: readonly string[];
  readonly class: RequestClass;
  /** 0 for first attempts; k ≥ 1 for requests that succeeded on their k-th retry. */
  readonly attempt: number;
  /** This path's share of completedRps, in [0, 1]. 0 when nothing completed. */
  readonly shareOfCompleted: number;
  /** Σ of the nodes' own p50s for this class along the path, plus attempt × tickSeconds × 1000, in ms. */
  readonly p50Ms: number;
  /** Σ of the nodes' own p99s for this class (deliberately conservative), plus the same retry delay, in ms. */
  readonly p99Ms: number;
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
  /**
   * Requests that failed this tick and will be retried next tick. They are
   * neither completed nor user-facing failures yet, so during an outage on
   * an edge with retries, completed and failed can both be 0 while this is
   * high. Compare completedRps with offeredRps, and look at this.
   */
  readonly pendingRetryRps: number;
  /**
   * User-facing failures as a share of everything that finished this tick:
   * failedRps / (completedRps + failedRps). 0 when nothing finished, which
   * includes ticks where every failure is waiting to be retried
   * (pendingRetryRps), so 0 does not by itself mean "healthy".
   */
  readonly errorRate: number;
  /**
   * End-to-end latency of SUCCESSFUL requests, in ms: the paths' latencies
   * combined into one distribution (percentiles.ts, ADR 0004). 0 when
   * nothing completed (read it with errorRate, pendingRetryRps and
   * completedRps vs offeredRps).
   */
  readonly latency: { readonly p50Ms: number; readonly p99Ms: number };
  /**
   * The paths requests took, with their share of completedRps. Reads first,
   * then writes; see paths.ts for which paths are listed and in what order.
   */
  readonly paths: readonly PathMetrics[];
  /**
   * ILLUSTRATIVE monthly cost of the architecture in US dollars: the sum of
   * every node's monthlyCostUsd(config) from its component type. For
   * comparing choices only, not real prices.
   */
  readonly monthlyCostUsd: number;
  /** Per node, by node id. */
  readonly nodes: Readonly<Record<string, NodeMetrics>>;
  /** Per edge, in the order of the state's edges for this tick (after its changes). */
  readonly edges: readonly EdgeMetrics[];
  /** What happened this tick, in order: incidents first, then actions. */
  readonly events: readonly TickEvent[];
}
