// Database: the last stop for every request that needs stored data.
//
// Modelled as one M/M/c queue with `cores` servers and separate service times
// for reads and writes (see mixedQueue.ts). It is a leaf: it forwards nothing.
// Reads and writes share the queue's wait but each reports its own latency:
// the wait plus its own service time.
//
// Adding an index or moving to a bigger server is done by choices that
// patch this config: an index lowers `serviceTimeMs.read`, raises
// `serviceTimeMs.write` and takes extra `storageGb`; a bigger server raises
// `cores` (the service times stay the same). There are no flags for that here.

import { z } from "zod";

import { MAX_ABANDONED_WORK_SHARE } from "../queueing.ts";
import { MAX_SERVERS } from "../scenario/limits.ts";
import { healthEffect } from "./health.ts";
import { EMPTY_QUEUE, mixedQueueTick, type QueueState } from "./mixedQueue.ts";
import { scaleRates, ZERO_RATES } from "./rates.ts";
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
  /**
   * How much of a query's work the database still does when the caller has
   * given up waiting for it. 0: it skips abandoned queries, because the
   * caller cancels them or sends its deadline along. Above 0: nobody tells
   * the database, so it spends time on answers that are thrown away. With
   * retries on the edge into it, that can keep it overloaded after the
   * original problem is gone (a retry storm).
   */
  abandonedWorkShare: z.number().min(0).max(MAX_ABANDONED_WORK_SHARE).default(0),
});

export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;

export const database: ComponentType<DatabaseConfig, QueueState> = {
  type: "database",
  configSchema: DatabaseConfigSchema,

  initialState: () => EMPTY_QUEUE,

  step({ config, state, health, arrivals, tickSeconds }) {
    const effect = healthEffect(health);
    const queue = mixedQueueTick({
      servers: effect.available ? config.cores : 0,
      serviceTimeMs: scaleRates(config.serviceTimeMs, effect.slowdown),
      arrivals,
      state,
      tickSeconds,
      timeoutMs: config.timeoutMs,
      abandonedWorkShare: config.abandonedWorkShare,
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
      wastedShare: queue.wastedShare,
    };
  },

  monthlyCostUsd: (config) =>
    COST.baseUsd + COST.perCoreUsd * config.cores + COST.perStorageGbUsd * config.storageGb,
};
