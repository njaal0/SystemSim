// Insert a cache between the app servers and the database.
//
// The main operation: insertNode on the edge app -> db. It replaces that
// edge with app -> cache and cache -> db in one step, so the app is never
// left without a path to the database.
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
//
// After a read replica (addReadReplica.ts), the cache goes in front of both
// databases. If the app also has a reads-only edge app -> replica, two more
// operations move it behind the cache: removeEdge app -> replica, then
// addEdge cache -> replica with `classes: ["read"]`. The cache then splits
// its read misses between the database and the replica. All three
// operations are applied as one list, all or nothing, and the graph rule
// that every node routes every class is checked only at the end.
//
// The retry policy moves the same way as for the database: cache -> replica
// gets the retries of the old app -> replica edge. The retries IN FLIGHT on
// app -> replica cannot move with it, because no operation moves an edge:
// removeEdge drops them, step.ts counts them as failed requests in that tick
// (simulation/operations.ts, Conservation), and a note event says how many
// (simulation/changes.ts). They are non-zero only if the edge has retries and
// the replica failed requests in the tick before; a healthy replica fails
// only a tiny share (random timeouts). In Growing pains app -> db has no
// retries, so app -> replica has none and nothing is lost.

import { appServer } from "../components/appServer.ts";
import { cache } from "../components/cache.ts";
import { database } from "../components/database.ts";
import { readReplica } from "../components/readReplica.ts";
import { carries } from "../scenario/edgeClasses.ts";
import type { Operation } from "../scenario/operation.ts";
import type { NodeState, SimState } from "../simulation/state.ts";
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

/** The app's reads-only edge to the first read replica, if it has one. */
function readsOnlyEdgeToReplica(state: SimState, app: NodeState) {
  const replica = firstNodeOfType(state, readReplica.type);
  if (replica === undefined) return undefined;
  return state.edges.find((e) => e.from === app.id && e.to === replica.id && carries(e, "read") && !carries(e, "write"));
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
    const operations: Operation[] = [
      { op: "insertNode", node: { id, type: cache.type, config: { startWarm: false } }, from: app.id, to: db.id },
    ];
    const replicaEdge = readsOnlyEdgeToReplica(state, app);
    if (replicaEdge !== undefined) {
      operations.push(
        { op: "removeEdge", from: app.id, to: replicaEdge.to },
        { op: "addEdge", from: id, to: replicaEdge.to, retries: replicaEdge.retries, classes: ["read"] },
      );
    }
    return operations;
  },

  notes: [
    "Users may see stale data for up to the cache's expiry time.",
    "If the cache fails, the database takes the full load again.",
  ],
};
