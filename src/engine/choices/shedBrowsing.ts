// Shed load: the load balancer turns away part of the product page views.
//
// One operation: setConfig on the ENTRY node, setting `shedReadShare`
// (components/loadBalancer.ts). That share of reads fails at once with a
// "busy, try again soon" page, before it reaches anything behind the load
// balancer. Orders (writes) are never turned away, so the part of the shop
// that earns money keeps working while the database gets fewer reads.
//
// Only at the entry, and only if the entry is a load balancer: at the entry
// nobody retries the turned-away reads, so they are user-facing failures.
// Behind an edge with retries they would be retried like any failure. In any
// other graph the choice (and stopShedding) is unavailable.
//
// The share is fixed (CHOICE_TUNING.shedReadShare). It was chosen by
// measuring Cold cache: the smallest of 0.5, 0.6 and 0.7 that keeps the
// database below 100% throughout the cache outage when chosen at its start
// (see the story tests in src/scenarios/scenarios.test.ts).
//
// Shedding stays on until the visitor stops it (stopShedding.ts), also after
// the cause has gone, as it would in real life unless someone switches it off.

import { loadBalancer, type LoadBalancerConfig, LoadBalancerConfigSchema } from "../components/loadBalancer.ts";
import type { SimState } from "../simulation/state.ts";
import type { Target } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import type { Choice } from "./types.ts";

/**
 * The load balancer that sheds, with its typed config: the entry node if it
 * is a load balancer, otherwise none (see the top). Shared with stopShedding.ts.
 */
export function sheddingTarget(state: SimState): Target<LoadBalancerConfig> | undefined {
  const entry = state.nodes.find((node) => node.id === state.entry);
  if (entry === undefined || entry.type !== loadBalancer.type) return undefined;
  const parsed = LoadBalancerConfigSchema.safeParse(entry.config);
  return parsed.success ? { node: entry, config: parsed.data } : undefined;
}

/** "6 in 10" for 0.6. The tuned share is a whole number of tenths. */
const shareInTen = `${Math.round(CHOICE_TUNING.shedReadShare * 10)} in 10`;

export const shedBrowsing: Choice = {
  id: "shedBrowsing",
  label: "Turn away some browsing",
  description:
    `The load balancer turns away ${shareInTen} product page views with a "busy, try again soon" page. ` +
    "Orders always go through.",

  /** While the load balancer sheds nothing. */
  isAvailable(state) {
    const lb = sheddingTarget(state);
    return lb !== undefined && lb.config.shedReadShare === 0;
  },

  operations(state) {
    const lb = sheddingTarget(state);
    if (lb === undefined) return [];
    return [{ op: "setConfig", node: lb.node.id, patch: { shedReadShare: CHOICE_TUNING.shedReadShare } }];
  },

  notes: [
    "Visitors who are turned away may leave, or come back later. The simulator does not model them coming back.",
    "It protects orders, the part of the shop that earns money.",
    "It stays on until you stop it, also after the problem is gone.",
    "Turned-away views count as failed requests, so the error rate goes up while it is on.",
  ],
};
