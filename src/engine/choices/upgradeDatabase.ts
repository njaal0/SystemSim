// Scale up: move the database to a server with twice the cores.
//
// The primary only: a read replica (components/readReplica.ts) keeps its own
// size. In real life a replica's server is chosen separately and is often
// smaller or bigger than the primary's. (An index, by contrast, reaches the
// replicas: see addDatabaseIndex.ts.)

import { database, DatabaseConfigSchema } from "../components/database.ts";
import type { SimState } from "../simulation/state.ts";
import { findTarget } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import type { Choice } from "./types.ts";

const target = (state: SimState) => findTarget(state, database.type, DatabaseConfigSchema);

export const upgradeDatabase: Choice = {
  id: "upgradeDatabase",
  label: "Upgrade the database server",
  description: "Move the database to a bigger server with twice as many cores.",

  isAvailable(state) {
    const db = target(state);
    return db !== undefined && db.config.cores < CHOICE_TUNING.maxDatabaseCores;
  },

  /** cores × 2, capped at the biggest server (so 40 cores become 64, not 80). */
  operations(state) {
    const db = target(state);
    if (db === undefined) return [];
    const cores = Math.min(db.config.cores * CHOICE_TUNING.databaseCoreMultiplier, CHOICE_TUNING.maxDatabaseCores);
    return [{ op: "setConfig", node: db.node.id, patch: { cores } }];
  },

  notes: [
    "A bigger server has a ceiling: there is a largest machine you can buy, and each step up costs more than the last.",
    "Moving to a bigger server usually needs a failover or some downtime.",
  ],
};
