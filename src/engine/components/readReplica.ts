// Read replica: a copy of the database that answers reads.
//
// It is the database's model under another name: the same config, the same
// M/M/c queue with separate read and write service times (mixedQueue.ts),
// the same health effects and the same illustrative price for a server of
// that size. Only the type name differs, so the diagram and the choices can
// tell the copy from the primary.
//
// Which requests reach it is decided by the graph, not here: the
// addReadReplica choice connects it with an edge that carries reads only
// (scenario/edgeClasses.ts), so the upstream node shares its reads between
// the database and the replica and sends every write to the database. If a
// scenario did send writes here, the replica would serve them exactly as the
// database does.
//
// Assumptions (simplifications, for the assumptions page):
// - Applying the primary's writes costs the replica nothing. A real replica
//   replays every write, which takes some of its capacity; that cost is
//   ignored here.
// - There is no replication lag in the numbers. A real replica runs slightly
//   behind the primary, so it can return slightly old data. The engine cannot
//   measure staleness honestly, so the choice states it as a written note
//   instead (choices/addReadReplica.ts).

import { database, DatabaseConfigSchema, type DatabaseConfig } from "./database.ts";
import type { QueueState } from "./mixedQueue.ts";
import type { ComponentType } from "./types.ts";

export const readReplica: ComponentType<DatabaseConfig, QueueState> = {
  type: "readReplica",
  configSchema: DatabaseConfigSchema,
  initialState: (config) => database.initialState(config),
  step: (input) => database.step(input),
  monthlyCostUsd: (config) => database.monthlyCostUsd(config),
};
