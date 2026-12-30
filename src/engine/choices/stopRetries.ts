// Stop retrying: failed calls to the database are no longer sent again.
//
// For every edge into the database, or into a read replica, that has
// retries: removeEdge, then addEdge with the same ends and classes and no
// `retries`. No operation changes an edge in place. The operations are one
// list, applied all or nothing, and the rule that every node routes every
// class is checked only at the end, so the moment without the edge is fine.
//
// Retries IN FLIGHT on those edges are lost: removeEdge drops them, step.ts
// counts them as failed requests in that tick, and a note event says how many
// (simulation/changes.ts). They would have been the last wave of retries.
//
// Edge order: a replaced edge moves to the end of the list. The replaced
// edges keep their order among themselves, but one that had retries ends up
// after one that had none. That decides nothing in the flow (a node splits
// its traffic equally, whatever the order); the only rule that reads the
// order is addReadReplica's "first edge into the database", which matters
// only if several nodes call the database directly.

import { database } from "../components/database.ts";
import { readReplica } from "../components/readReplica.ts";
import type { Operation } from "../scenario/operation.ts";
import type { EdgeState, SimState } from "../simulation/state.ts";
import { firstNodeOfType } from "./targets.ts";
import type { Choice } from "./types.ts";

/** The edges with retries that end at the first database or at any read replica, in state order. */
function retryingEdges(state: SimState): EdgeState[] {
  const db = firstNodeOfType(state, database.type);
  const targets = new Set(state.nodes.filter((n) => n === db || n.type === readReplica.type).map((n) => n.id));
  return state.edges.filter((edge) => targets.has(edge.to) && edge.retries > 0);
}

export const stopRetries: Choice = {
  id: "stopRetries",
  label: "Stop automatic retries",
  description: "When a call to the database, or a read replica, fails, it is not sent again.",

  /** While some call to the database or a replica is retried. */
  isAvailable(state) {
    return retryingEdges(state).length > 0;
  },

  operations(state) {
    return retryingEdges(state).flatMap(({ from, to, classes }): Operation[] => [
      { op: "removeEdge", from, to },
      { op: "addEdge", from, to, ...(classes === undefined ? {} : { classes: [...classes] }) },
    ]);
  },

  notes: [
    "A brief failure that a retry would have hidden now reaches the user directly.",
    "Real systems more often limit retries than remove them: a retry budget caps how many are sent, and backoff with jitter spreads them out.",
  ],
};
