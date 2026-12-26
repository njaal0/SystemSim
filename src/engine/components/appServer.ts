// App server: a group of identical servers running the application code.
//
// Modelled as one M/M/c queue with `servers` servers that handles both reads
// and writes (see mixedQueue.ts). Every request it serves needs the next tier
// (cache or database), so it forwards everything it served.
// Reads and writes share the queue's wait but each reports its own latency:
// the wait plus its own service time.
//
// Retries are NOT done here. Retrying failed requests is the simulation
// core's job (task 6): it adds them to the caller's arrivals in the next tick
// (ADR 0002 item 8).
//
// Known simplification (ADR 0002): a server does not hold a thread while it
// waits for the database, so a slow database does not use up app servers.

import { z } from "zod";

import { MAX_SERVERS } from "../scenario/limits.ts";
import { healthEffect } from "./health.ts";
import { EMPTY_QUEUE, mixedQueueTick, type QueueState } from "./mixedQueue.ts";
import type { ComponentType } from "./types.ts";

// ILLUSTRATIVE costs, not real prices. They only make choices comparable.
const COST = {
  /** Monthly cost of one app server instance. */
  perServerUsd: 35,
};

export const AppServerConfigSchema = z.strictObject({
  /** Number of identical server instances, 1 to MAX_SERVERS (scenario/limits.ts). */
  servers: z.number().int().min(1).max(MAX_SERVERS, `at most ${MAX_SERVERS} servers`).default(2),
  /** Mean time one server spends on one request, per class, in ms. */
  serviceTimeMs: z
    .strictObject({ read: z.number().positive(), write: z.number().positive() })
    .default({ read: 20, write: 30 }),
  /** Requests that cannot finish within this time fail, in ms. */
  timeoutMs: z.number().positive().default(10_000),
});

export type AppServerConfig = z.infer<typeof AppServerConfigSchema>;
export type AppServerState = QueueState;

export const appServer: ComponentType<AppServerConfig, AppServerState> = {
  type: "appServer",
  label: "App server",
  configSchema: AppServerConfigSchema,

  initialState: () => EMPTY_QUEUE,

  step({ config, state, health, arrivals, tickSeconds }) {
    const effect = healthEffect(health);
    const queue = mixedQueueTick({
      servers: effect.available ? config.servers : 0,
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
      // Every request served here needs the next tier.
      forwarded: queue.served,
      latency: queue.latency,
      utilisation: queue.utilisation,
      backlog: queue.backlog,
    };
  },

  monthlyCostUsd: (config) => COST.perServerUsd * config.servers,
};
