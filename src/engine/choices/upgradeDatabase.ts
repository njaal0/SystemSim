// Scale up: move the database to a server with twice the cores.
//
// Every read replica (components/readReplica.ts) is upgraded with it. The
// replica shares the database's reads equally (a node splits each class
// equally over its edges, whatever their capacity), so a replica left at the
// old size would become the bottleneck after an upgrade, and no choice could
// fix it. Keeping replicas as big as the primary is also common practice, so
// that a replica can take over if the primary fails. So "replica, then
// upgrade" ends with the same replica as "upgrade, then replica" (which
// copies the upgraded database), as with an index (addDatabaseIndex.ts).
//
// Each node's own cores are doubled and capped, so a replica that differs
// from the database keeps its own numbers. A node already at the cap gets no
// operation.

import { database, DatabaseConfigSchema, type DatabaseConfig } from "../components/database.ts";
import { readReplica } from "../components/readReplica.ts";
import type { Operation } from "../scenario/operation.ts";
import type { SimState } from "../simulation/state.ts";
import { allTargets, findTarget, type Target } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import type { Choice } from "./types.ts";

const target = (state: SimState) => findTarget(state, database.type, DatabaseConfigSchema);

/** Whether this node is below the biggest server on offer. */
const canGrow = ({ config }: Target<DatabaseConfig>) => config.cores < CHOICE_TUNING.maxDatabaseCores;

/** cores × 2, capped at the biggest server (so 40 cores become 64, not 80). */
function upgradeNode({ node, config }: Target<DatabaseConfig>): Operation {
  const cores = Math.min(config.cores * CHOICE_TUNING.databaseCoreMultiplier, CHOICE_TUNING.maxDatabaseCores);
  return { op: "setConfig", node: node.id, patch: { cores } };
}

export const upgradeDatabase: Choice = {
  id: "upgradeDatabase",
  label: "Upgrade the database server",
  description: "Move the database, and any read replica, to bigger servers with twice as many cores.",

  /** While the database itself can still grow (replicas follow it, they do not decide). */
  isAvailable(state) {
    const db = target(state);
    return db !== undefined && canGrow(db);
  },

  /** One setConfig for the database, then one for each read replica below the cap, in node order. */
  operations(state) {
    const db = target(state);
    if (db === undefined || !canGrow(db)) return [];
    const replicas = allTargets(state, readReplica.type, DatabaseConfigSchema);
    return [db, ...replicas].filter(canGrow).map(upgradeNode);
  },

  notes: [
    "A bigger server has a ceiling: there is a largest machine you can buy, and each step up costs more than the last.",
    "Moving to a bigger server usually needs a failover or some downtime.",
    "A read replica is upgraded too, so it stays as big as the database, and costs as much.",
  ],
};
