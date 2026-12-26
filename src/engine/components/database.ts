// Database: the last stop for every request that needs stored data.
//
// Modelled as one M/M/c queue with `cores` servers and separate service times
// for reads and writes (see mixedQueue.ts). It is a leaf: it forwards nothing.
// Reads and writes share the queue's wait but each reports its own latency:
// the wait plus its own service time.
//
// Adding an index or moving to a bigger server is done later by choices that
// patch this config (task 7): an index lowers `serviceTimeMs.read`, raises
// `serviceTimeMs.write` and takes extra `storageGb`; a bigger server raises
// `cores` (the service times stay the same). There are no flags for that here.

import { z } from "zod";

import { MAX_SERVERS } from "../scenario/limits.ts";
import { healthEffect } from "./health.ts";
import { EMPTY_QUEUE, mixedQueueTick, type QueueState } from "./mixedQueue.ts";
import { ZERO_RATES } from "./rates.ts";
import type { ComponentType } from "./types.ts";

// ILLUSTRATIVE costs, not real prices. They only make choices comparable.
const COST = {
  /** Monthly base cost of a managed database (backups, management). */
  baseUsd: 30,
  /** Extra monthly cost per CPU core. */
  perCoreUsd: 40,
  /** Monthly cost per GB of storage (data plus indexes). */
  perStorageGbUsd: 0.2,
};

export const DatabaseConfigSchema = z.strictObject({
  /** Number of CPU cores, each serving one query at a time; 1 to MAX_SERVERS (scenario/limits.ts). */
  cores: z.number().int().min(1).max(MAX_SERVERS, `at most ${MAX_SERVERS} cores`).default(4),
  /** Mean time one core spends on one query, per class, in ms. */
  serviceTimeMs: z
    .strictObject({ read: z.number().positive(), write: z.number().positive() })
    .default({ read: 5, write: 10 }),
  /** Queries that cannot finish within this time fail, in ms. */
  timeoutMs: z.number().positive().default(5_000),
  /** Disk space for the data and its indexes, in GB. Only affects cost. */
  storageGb: z.number().positive().default(100),
});

export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;
export type DatabaseState = QueueState;

export const database: ComponentType<DatabaseConfig, DatabaseState> = {
  type: "database",
  label: "Database",
  configSchema: DatabaseConfigSchema,

  initialState: () => EMPTY_QUEUE,

  step({ config, state, health, arrivals, tickSeconds }) {
    const effect = healthEffect(health);
    const queue = mixedQueueTick({
      servers: effect.available ? config.cores : 0,
      serviceTimeMs: {
        read: config.serviceTimeMs.read * effect.slowdown,
        write: config.serviceTimeMs.write * effect.slowdown,
      },
      arrivals,
      state,
      tickSeconds,
      timeoutMs: config.timeoutMs,
    });
    return {
      state: queue.state,
      served: queue.served,
      failed: queue.failed,
      // A leaf: nothing goes further.
      forwarded: ZERO_RATES,
      latency: queue.latency,
      utilisation: queue.utilisation,
      backlog: queue.backlog,
    };
  },

  monthlyCostUsd: (config) =>
    COST.baseUsd + COST.perCoreUsd * config.cores + COST.perStorageGbUsd * config.storageGb,
};
