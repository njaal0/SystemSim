// Skip abandoned requests: the database stops working on a request once its
// caller has given up waiting for it.
//
// One setConfig of `abandonedWorkShare: 0` (components/database.ts) for the
// database, and one for each read replica, that still does such work. The
// capacity stays the same: only what it is spent on changes (ADR 0002 item 7).

import { database, DatabaseConfigSchema } from "../components/database.ts";
import { readReplica } from "../components/readReplica.ts";
import type { SimState } from "../simulation/state.ts";
import { allTargets, findTarget } from "./targets.ts";
import type { Choice } from "./types.ts";

/** The first database and every read replica that still work on abandoned requests. */
function wastefulNodes(state: SimState) {
  const db = findTarget(state, database.type, DatabaseConfigSchema);
  const replicas = allTargets(state, readReplica.type, DatabaseConfigSchema);
  return [...(db === undefined ? [] : [db]), ...replicas].filter(({ config }) => config.abandonedWorkShare > 0);
}

export const skipAbandonedRequests: Choice = {
  id: "skipAbandonedRequests",
  label: "Skip abandoned requests",
  description: "The database, and any read replica, drops a request once its caller has stopped waiting for the answer.",

  /** While the database or a replica still works on abandoned requests. */
  isAvailable(state) {
    return wastefulNodes(state).length > 0;
  },

  operations(state) {
    return wastefulNodes(state).map(({ node }) => ({ op: "setConfig", node: node.id, patch: { abandonedWorkShare: 0 } }));
  },

  notes: [
    "Every caller must pass on its deadline or cancel the request when it gives up, which takes work in every service.",
    "It does not add capacity: if more requests arrive than the database can handle, some still fail.",
  ],
};
