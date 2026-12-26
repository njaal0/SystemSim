// Add an index: reads get much faster, writes a little slower, and it takes storage.

import { database, DatabaseConfigSchema } from "../components/database.ts";
import type { SimState } from "../simulation/state.ts";
import { findTarget } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import type { Choice } from "./types.ts";

const ID = "addDatabaseIndex";

const target = (state: SimState) => findTarget(state, database.type, DatabaseConfigSchema);

export const addDatabaseIndex: Choice = {
  id: ID,
  label: "Add a database index",
  description: "Index the columns the shop searches by, so reads no longer scan whole tables.",

  /** Once only: a second index on the same columns would do nothing. Tracked in `appliedChoices`. */
  isAvailable(state) {
    return target(state) !== undefined && !state.appliedChoices.includes(ID);
  },

  /**
   * Scales both service times and the storage. `serviceTimeMs` is replaced
   * as a whole (setConfig merges shallowly), so the patch gives both classes.
   */
  operations(state) {
    const db = target(state);
    if (db === undefined) return [];
    const { read, write } = db.config.serviceTimeMs;
    const serviceTimeMs = {
      read: read * CHOICE_TUNING.indexReadServiceFactor,
      write: write * CHOICE_TUNING.indexWriteServiceFactor,
    };
    const storageGb = db.config.storageGb * CHOICE_TUNING.indexStorageFactor;
    return [{ op: "setConfig", node: db.node.id, patch: { serviceTimeMs, storageGb } }];
  },

  notes: [
    "Every write must also update the index, so writes get slightly slower.",
    "The index takes up extra storage.",
  ],
};
