// Add an index: reads get much faster, writes a little slower, and it takes storage.
//
// The index is created on the database and reaches every read replica too
// (components/readReplica.ts), as in a real database, where an index built
// on the primary is replicated to its copies. So "replica, then index" ends
// with the same replica as "index, then replica" (which copies the indexed
// database). Each node's own service times and storage are scaled, so a
// replica that differs from the database keeps its own numbers.

import { database, DatabaseConfigSchema, type DatabaseConfig } from "../components/database.ts";
import { readReplica } from "../components/readReplica.ts";
import type { Operation } from "../scenario/operation.ts";
import type { SimState } from "../simulation/state.ts";
import { findTarget } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import type { Choice } from "./types.ts";

const ID = "addDatabaseIndex";

const target = (state: SimState) => findTarget(state, database.type, DatabaseConfigSchema);

/**
 * Every read replica with its typed config. A replica whose config does not
 * parse (only possible in a hand-edited saved state) is skipped, as
 * `findTarget` treats such a node as missing.
 */
function replicas(state: SimState) {
  return state.nodes
    .filter((node) => node.type === readReplica.type)
    .flatMap((node) => {
      const parsed = DatabaseConfigSchema.safeParse(node.config);
      return parsed.success ? [{ node, config: parsed.data }] : [];
    });
}

/**
 * The setConfig that indexes one node: both service times and the storage
 * scaled. `serviceTimeMs` is replaced as a whole (setConfig merges
 * shallowly), so the patch gives both classes.
 */
function indexNode(node: string, config: DatabaseConfig): Operation {
  const { read, write } = config.serviceTimeMs;
  const serviceTimeMs = {
    read: read * CHOICE_TUNING.indexReadServiceFactor,
    write: write * CHOICE_TUNING.indexWriteServiceFactor,
  };
  const storageGb = config.storageGb * CHOICE_TUNING.indexStorageFactor;
  return { op: "setConfig", node, patch: { serviceTimeMs, storageGb } };
}

export const addDatabaseIndex: Choice = {
  id: ID,
  label: "Add a database index",
  description: "Index the columns the shop searches by, so reads no longer scan whole tables.",

  /**
   * Once only: a second index on the same columns would do nothing. Tracked
   * in `appliedChoices`. A replica added after the index copies the indexed
   * database, so it never needs the index again either.
   */
  isAvailable(state) {
    return target(state) !== undefined && !state.appliedChoices.includes(ID);
  },

  /** One setConfig for the database, then one for each read replica, in node order. */
  operations(state) {
    const db = target(state);
    if (db === undefined) return [];
    return [db, ...replicas(state)].map(({ node, config }) => indexNode(node.id, config));
  },

  notes: [
    "Every write must also update the index, so writes get slightly slower.",
    "The index takes up extra storage.",
  ],
};
