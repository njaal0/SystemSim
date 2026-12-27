// Load balancer: spreads traffic over the servers behind it.
//
// In the model it passes every request it serves straight on to its
// downstream node(s), adding a small fixed latency. It has a maximum
// throughput, `maxRps`, so in principle it can saturate like anything else
// (see fixedLatencyQueue.ts). When it is down, every request fails.
//
// Load shedding: `shedReadShare` of the arriving reads is turned away at
// once, with a "busy, try again soon" page. Those reads count as failed, have
// no latency and use none of the load balancer's capacity: they never join
// its queue. They are user-facing failures only when the load balancer is the
// entry: at the entry, nobody retries them; behind an edge with retries, they
// would be retried like any failure (so the shedBrowsing choice only acts on
// a load balancer at the entry). Writes are never shed, so every order still
// goes through. The rest goes through the queue as usual. With the default
// of 0 nothing is shed and the numbers are exactly as without shedding.
// Simplification: a turned-away visitor does not come back later; the
// offered load stays as the scenario sets it.

import { z } from "zod";

import { fixedLatencyQueueTick, latencyBelowTimeout } from "./fixedLatencyQueue.ts";
import { EMPTY_QUEUE, type QueueState } from "./mixedQueue.ts";
import { clampUnit, cleanRates } from "./rates.ts";
import type { ComponentType } from "./types.ts";

// ILLUSTRATIVE costs, not real prices. They only make choices comparable.
const COST = {
  /** Flat monthly fee for a managed load balancer. */
  baseUsd: 18,
  /** Extra per 1,000 rps of provisioned throughput. */
  per1000RpsUsd: 0.1,
};

export const LoadBalancerConfigSchema = z.strictObject({
  /** Time a request spends in the load balancer, in ms. */
  latencyMs: z.number().nonnegative().default(1),
  /** Maximum throughput in requests per second. */
  maxRps: z.number().positive().default(100_000),
  /** How long a request may wait when the load balancer is saturated, in ms. */
  timeoutMs: z.number().positive().default(30_000),
  /** Share of arriving reads turned away at once (load shedding), 0 to 1. Writes are never shed. */
  shedReadShare: z.number().min(0).max(1).default(0),
}).superRefine(latencyBelowTimeout);

export type LoadBalancerConfig = z.infer<typeof LoadBalancerConfigSchema>;
export type LoadBalancerState = QueueState;

export const loadBalancer: ComponentType<LoadBalancerConfig, LoadBalancerState> = {
  type: "loadBalancer",
  label: "Load balancer",
  configSchema: LoadBalancerConfigSchema,

  initialState: () => EMPTY_QUEUE,

  step({ config, state, health, arrivals, tickSeconds }) {
    // Shedding happens before the queue (see the top). The share is clamped
    // in case a revived state carries an out-of-range value.
    const arriving = cleanRates(arrivals);
    const shedReads = arriving.read * clampUnit(config.shedReadShare);
    const result = fixedLatencyQueueTick({
      maxRps: config.maxRps,
      latencyMs: config.latencyMs,
      timeoutMs: config.timeoutMs,
      health,
      arrivals: { read: arriving.read - shedReads, write: arriving.write },
      state,
      tickSeconds,
    });
    return {
      state: result.state,
      served: result.served,
      failed: { read: result.failed.read + shedReads, write: result.failed.write },
      // Everything served is passed on to the servers behind it.
      forwarded: result.served,
      latency: result.latency,
      utilisation: result.utilisation,
      backlog: result.backlog,
    };
  },

  monthlyCostUsd: (config) => COST.baseUsd + (COST.per1000RpsUsd * config.maxRps) / 1000,
};
