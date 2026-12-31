// The one place where choices are registered (ADR 0003).
//
// Adding a choice means writing its module and adding one line to REGISTRY
// below. A scenario lists the ids it offers in `availableChoices`;
// src/engine/session.ts checks them here and hands `getChoice` to the core's
// `step`, which never imports this file (ADR 0003).

import { addAppServer } from "./addAppServer.ts";
import { addCache } from "./addCache.ts";
import { addDatabaseIndex } from "./addDatabaseIndex.ts";
import { addReadReplica } from "./addReadReplica.ts";
import { restartCache } from "./restartCache.ts";
import { shedBrowsing } from "./shedBrowsing.ts";
import { skipAbandonedRequests } from "./skipAbandonedRequests.ts";
import { stopRetries } from "./stopRetries.ts";
import { stopShedding } from "./stopShedding.ts";
import type { Choice } from "./types.ts";
import { upgradeDatabase } from "./upgradeDatabase.ts";

/** Every choice, by id. Add new choices here. */
const REGISTRY: Readonly<Record<string, Choice>> = Object.freeze({
  [addAppServer.id]: addAppServer,
  [upgradeDatabase.id]: upgradeDatabase,
  [addDatabaseIndex.id]: addDatabaseIndex,
  [addCache.id]: addCache,
  [addReadReplica.id]: addReadReplica,
  [shedBrowsing.id]: shedBrowsing,
  [stopShedding.id]: stopShedding,
  [restartCache.id]: restartCache,
  [stopRetries.id]: stopRetries,
  [skipAbandonedRequests.id]: skipAbandonedRequests,
});

/** Ids of all registered choices. */
export function choiceIds(): string[] {
  return Object.keys(REGISTRY);
}

/**
 * The choice with this id, or undefined if there is none. Uses an
 * own-property check, so ids such as "toString" or "__proto__" are unknown
 * rather than reaching the object prototype.
 */
export function getChoice(id: string): Choice | undefined {
  return Object.hasOwn(REGISTRY, id) ? REGISTRY[id] : undefined;
}
