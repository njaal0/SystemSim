// Load balancer: spreads traffic over the servers behind it.
//
// In the model it passes every request it serves straight on to its
// downstream node(s), adding a small fixed latency. It has a maximum
// throughput, `maxRps`, so in principle it can saturate like anything else
// (see fixedLatencyQueue.ts). When it is down, every request fails.

import { z } from "zod";

import { fixedLatencyQueueTick, latencyBelowTimeout } from "./fixedLatencyQueue.ts";
import { EMPTY_QUEUE, type QueueState } from "./mixedQueue.ts";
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
}).superRefine(latencyBelowTimeout);

export type LoadBalancerConfig = z.infer<typeof LoadBalancerConfigSchema>;
export type LoadBalancerState = QueueState;

export const loadBalancer: ComponentType<LoadBalancerConfig, LoadBalancerState> = {
  type: "loadBalancer",
  label: "Load balancer",
  configSchema: LoadBalancerConfigSchema,

  initialState: () => EMPTY_QUEUE,

  step({ config, state, health, arrivals, tickSeconds }) {
    const result = fixedLatencyQueueTick({
      maxRps: config.maxRps,
      latencyMs: config.latencyMs,
      timeoutMs: config.timeoutMs,
      health,
      arrivals,
      state,
      tickSeconds,
    });
    return {
      state: result.state,
      served: result.served,
      failed: result.failed,
      // Everything served is passed on to the servers behind it.
      forwarded: result.served,
      latency: result.latency,
      utilisation: result.utilisation,
      backlog: result.backlog,
    };
  },

  monthlyCostUsd: (config) => COST.baseUsd + (COST.per1000RpsUsd * config.maxRps) / 1000,
};
