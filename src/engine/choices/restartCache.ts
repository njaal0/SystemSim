// Restart the crashed cache now, sooner than any automatic recovery.
//
// One operation: setHealth "up" on the first cache that is down and has lost
// its contents. The cache component empties itself while it is down (its
// warmth drops to 0 in the first tick it is down, see components/cache.ts),
// and a cache that comes back up starts from that warmth, so the restarted
// cache is empty and warms up over `warmupSeconds`. Until then most reads
// still miss and reach the database.
//
// Why "and has lost its contents": an incident applies at the start of its
// tick, before the visitor's actions, but the warmth only drops when the
// cache next steps. In the crash tick itself the cache is down with its
// contents still counted, so a restart then would bring it back warm and
// undo the crash. The choice is therefore unavailable until the warmth is 0
// (from the next tick on; a down cache always empties to exactly 0). Asking
// for 0 rather than "below 1" also covers a cache that crashes while still
// warming up.
//
// If the scenario also brings the cache back by itself later (Cold cache's
// tick 120 incident), that incident then changes nothing, and its event says
// so (simulation/changes.ts, `noEffect`).

import { cache } from "../components/cache.ts";
import type { NodeState, SimState } from "../simulation/state.ts";
import type { Choice } from "./types.ts";

/** A cache node's warmth, 0 (empty) to 1 (full). A state without one counts as empty. */
function warmth(node: NodeState): number {
  const value: unknown = (node.state as { warmth?: unknown } | null)?.warmth;
  return typeof value === "number" ? value : 0;
}

/** The first cache node that is down and has lost (some of) its contents, in declaration order. */
const crashedCache = (state: SimState) =>
  state.nodes.find((node) => node.type === cache.type && node.health.status === "down" && warmth(node) === 0);

export const restartCache: Choice = {
  id: "restartCache",
  label: "Restart the cache",
  description: "Restart the crashed cache server now. It comes back empty and has to warm up.",

  /** While some cache is down and has lost its contents. */
  isAvailable(state) {
    return crashedCache(state) !== undefined;
  },

  operations(state) {
    const node = crashedCache(state);
    if (node === undefined) return [];
    return [{ op: "setHealth", node: node.id, health: "up" }];
  },

  notes: ["A restarted cache is empty, so the database stays busy until the cache has warmed up."],
};
