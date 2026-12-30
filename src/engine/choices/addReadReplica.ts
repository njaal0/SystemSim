// Add a read replica: a copy of the database that shares the reads.
//
// One operation: addNode of a readReplica (components/readReplica.ts) as big
// as the database (the same cores, service times, timeout, storage and share
// of abandoned work), with one edge from the database's upstream node U:
// U -> replica, carrying reads only. U then splits its reads equally between
// the database and the replica, and still sends every write to the database
// (scenario/edgeClasses.ts, simulation/step.ts).
//
// U is the start of the first edge, in state order, that ends at the
// database and carries every class: the app server in Growing pains, the
// cache in Cold cache. In Cold cache the replica therefore sits behind the
// cache, and while the cache is down (bypassed) it gets half of all reads.
//
// Retries: U -> replica copies the retries of U -> db. It is the same caller
// making the same kind of call, so it follows the same retry policy. The new
// edge has nothing in flight.
//
// A replica copies whatever the database looks like when the choice is made,
// e.g. an index added before. An index added later reaches the replica too
// (addDatabaseIndex.ts), as a real index built on the primary is replicated.
// An upgrade made later reaches the replica too (upgradeDatabase.ts), so it
// stays as big as the database.

import { database, DatabaseConfigSchema } from "../components/database.ts";
import { readReplica } from "../components/readReplica.ts";
import { carriesEveryClass } from "../scenario/edgeClasses.ts";
import type { EdgeState, SimState } from "../simulation/state.ts";
import { findTarget, firstNodeOfType, unusedNodeId } from "./targets.ts";
import type { Choice } from "./types.ts";

/** The database, its typed config and the first edge into it that carries every class. */
function targets(state: SimState) {
  const db = findTarget(state, database.type, DatabaseConfigSchema);
  if (db === undefined) return undefined;
  const upstream: EdgeState | undefined = state.edges.find((e) => e.to === db.node.id && carriesEveryClass(e));
  return upstream === undefined ? undefined : { db, upstream };
}

export const addReadReplica: Choice = {
  id: "addReadReplica",
  label: "Add a read replica",
  description:
    "Add a copy of the database that answers reads. They are shared between the database and the copy; writes, such as orders, still go only to the database.",
  /** Once: while there is no read replica, and something calls the database directly for every class. */
  isAvailable(state) {
    return firstNodeOfType(state, readReplica.type) === undefined && targets(state) !== undefined;
  },
  operations(state) {
    const found = targets(state);
    if (found === undefined) return [];
    const { db, upstream } = found;
    const { cores, serviceTimeMs, timeoutMs, storageGb, abandonedWorkShare } = db.config;
    const id = unusedNodeId(state, "replica");
    return [
      {
        op: "addNode",
        node: {
          id,
          type: readReplica.type,
          config: { cores, serviceTimeMs: { ...serviceTimeMs }, timeoutMs, storageGb, abandonedWorkShare },
        },
        edges: [{ from: upstream.from, to: id, retries: upstream.retries, classes: ["read"] }],
      },
    ];
  },
  notes: [
    "The copy runs slightly behind the database, so a page can show slightly old data, such as a stock count or a price, for a moment.",
    "It is as big as the database, and costs as much.",
    "Every write, such as an order, still goes to the one database, so it does not help with writes.",
  ],
};
