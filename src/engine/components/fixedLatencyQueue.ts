// A component that adds a small fixed latency and has a maximum throughput,
// such as a load balancer or a cache.
//
// It is modelled as a queue with ONE very fast server whose service time is
// 1 / maxRps. Far below maxRps the queue adds almost nothing, so the latency
// is just the fixed `latencyMs`. Near and above maxRps the usual queueing
// behaviour takes over: waits grow, a backlog builds up and requests time
// out. That lets these components saturate in principle, using the same
// maths as everything else.
//
// The latency reported is `latencyMs + queue wait`. The tiny service time
// 1 / maxRps is not added on top; `latencyMs` already stands for the time a
// request spends inside the component. Reads and writes do the same work
// here, so both classes get the same latency.
//
// Timeout: the fixed latency uses up part of it, so the queue may only WAIT
// for what is left, `timeoutMs − latencyMs` (latencyMs adjusted for health).
// queueTick charges its own service time S against the timeout as well, but
// S is already part of latencyMs, so S is given back:
// queue timeout = timeoutMs − latencyMs + S. The reported latency is then
// latencyMs + wait ≤ timeoutMs.
// Config schemas require latencyMs < timeoutMs (see `latencyBelowTimeout`).
// A component degraded so far that its fixed latency alone reaches the
// timeout times out every request, which is what would happen for real.

import type { z } from "zod";

import { healthEffect } from "./health.ts";
import { mixedQueueTick, type QueueState } from "./mixedQueue.ts";
import type { ClassLatency, ComponentHealth, Percentiles, Rates } from "./types.ts";

export interface FixedLatencyQueueInput {
  /** Maximum throughput in requests per second at full health. */
  readonly maxRps: number;
  /** Time a request spends in the component at full health, in ms. */
  readonly latencyMs: number;
  /** Request timeout in ms, including the fixed latency. */
  readonly timeoutMs: number;
  readonly health: ComponentHealth;
  readonly arrivals: Rates;
  readonly state: QueueState;
  readonly tickSeconds: number;
}

export interface FixedLatencyQueueResult {
  readonly state: QueueState;
  readonly served: Rates;
  readonly failed: Rates;
  /** Read share of the work this tick (backlog and arrivals combined). */
  readonly readShare: number;
  /** The same for both classes: the work is identical. */
  readonly latency: ClassLatency;
  readonly utilisation: number;
  readonly backlog: number;
}

/** Advances a fixed-latency, capacity-capped component by one tick. */
export function fixedLatencyQueueTick(input: FixedLatencyQueueInput): FixedLatencyQueueResult {
  const health = healthEffect(input.health);
  // Degraded: everything, including the fixed latency, is `slowdown` times slower.
  const serviceTimeMs = (1000 / input.maxRps) * health.slowdown;
  const latencyMs = input.latencyMs * health.slowdown;

  const queue = mixedQueueTick({
    servers: health.available ? 1 : 0,
    serviceTimeMs: { read: serviceTimeMs, write: serviceTimeMs },
    arrivals: input.arrivals,
    state: input.state,
    tickSeconds: input.tickSeconds,
    // What is left of the timeout after the fixed latency (see the top).
    timeoutMs: Math.max(0, input.timeoutMs - latencyMs + serviceTimeMs),
  });

  // The fixed latency plus the queue's wait. A down component serves nothing
  // and reports no latency. The final min only matters in the edge case
  // above, where nothing is served anyway.
  const ownLatency = (waitMs: number): number =>
    health.available ? Math.min(input.timeoutMs, latencyMs + waitMs) : 0;
  const latency: Percentiles = { p50Ms: ownLatency(queue.wait.p50Ms), p99Ms: ownLatency(queue.wait.p99Ms) };

  return {
    state: queue.state,
    served: queue.served,
    failed: queue.failed,
    readShare: queue.readShare,
    latency: { read: latency, write: latency },
    utilisation: queue.utilisation,
    backlog: queue.backlog,
  };
}

/**
 * Config check shared by fixed-latency components: a fixed latency at or
 * above the timeout would time out every request, which is almost certainly
 * a mistake (e.g. a wrong unit), so it is rejected when the scenario loads.
 */
export function latencyBelowTimeout(
  config: { readonly latencyMs: number; readonly timeoutMs: number },
  ctx: z.RefinementCtx,
): void {
  if (config.latencyMs >= config.timeoutMs) {
    ctx.addIssue({
      code: "custom",
      path: ["timeoutMs"],
      message: `timeout (${config.timeoutMs} ms) must be greater than the fixed latency (${config.latencyMs} ms)`,
    });
  }
}
