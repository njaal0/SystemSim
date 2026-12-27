// Stop shedding load: the load balancer lets every product page view through
// again. One operation: setConfig `shedReadShare: 0` on the load balancer that
// shedBrowsing.ts acts on (the entry, if it is a load balancer).

import { sheddingTarget } from "./shedBrowsing.ts";
import type { Choice } from "./types.ts";

export const stopShedding: Choice = {
  id: "stopShedding",
  label: "Stop turning away browsing",
  description: "The load balancer lets every product page view through again.",

  /** While the load balancer sheds something. */
  isAvailable(state) {
    const lb = sheddingTarget(state);
    return lb !== undefined && lb.config.shedReadShare > 0;
  },

  operations(state) {
    const lb = sheddingTarget(state);
    if (lb === undefined) return [];
    return [{ op: "setConfig", node: lb.node.id, patch: { shedReadShare: 0 } }];
  },

  notes: ["All product page views reach the servers behind the load balancer again."],
};
