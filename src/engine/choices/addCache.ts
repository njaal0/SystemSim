// Insert a cache between the app servers and the database.
//
// One operation: insertNode on the edge app -> db. It replaces that edge
// with app -> cache and cache -> db in one step, so the app is never left
// without a path to the database.
//
// The cache has the cache type's default config, except that it starts cold
// (`startWarm: false`): a new cache is empty and warms up as reads fill it.
//
// Retries: insertNode moves the app -> db edge's `retries`, and the retries
// in flight on it, to cache -> db; app -> cache gets none. The retry policy
// guarded calls to the database; those calls now come from the cache
// (misses and writes), so the policy goes with them. A cache never fails a
// request when it is down (it is bypassed, see components/cache.ts), so
// app -> cache has nothing to retry. The retries in flight still reach the
// database next tick, so making this choice during an overload causes no
// burst of failures.

import { appServer } from "../components/appServer.ts";
import { cache } from "../components/cache.ts";
import { database } from "../components/database.ts";
import type { SimState } from "../simulation/state.ts";
import { firstNodeOfType, unusedNodeId } from "./targets.ts";
import type { Choice } from "./types.ts";

/** The first app server and first database, if both exist and the app talks to the database directly. */
function targets(state: SimState) {
  const app = firstNodeOfType(state, appServer.type);
  const db = firstNodeOfType(state, database.type);
  if (app === undefined || db === undefined) return undefined;
  const connected = state.edges.some((e) => e.from === app.id && e.to === db.id);
  return connected ? { app, db } : undefined;
}

export const addCache: Choice = {
  id: "addCache",
  label: "Add a cache",
  description: "Keep popular reads in memory between the app servers and the database, so fewer queries reach the database.",

  /** Only while there is no cache at all, and the app talks to the database directly. */
  isAvailable(state) {
    return firstNodeOfType(state, cache.type) === undefined && targets(state) !== undefined;
  },

  operations(state) {
    const found = targets(state);
    if (found === undefined) return [];
    const { app, db } = found;
    const id = unusedNodeId(state, "cache");
    return [{ op: "insertNode", node: { id, type: cache.type, config: { startWarm: false } }, from: app.id, to: db.id }];
  },

  notes: [
    "Users may see stale data for up to the cache's expiry time.",
    "If the cache fails, the database takes the full load again.",
  ],
};
