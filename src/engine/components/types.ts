// The component contract (ADR 0002, ADR 0003).
//
// Every component type (load balancer, app server, cache, database, and later
// ones) implements `ComponentType` and is registered in `registry.ts`. The
// simulation core only ever talks to components through this contract, so it
// never needs to know which types exist.
//
// The model is a fluid flow: each tick a component receives arrival RATES
// (requests per second) per request class, serves what its capacity allows,
// and hands rates on to its downstream nodes. Config and state are plain JSON
// data, so the whole simulation state survives JSON.stringify and JSON.parse.

import type { z } from "zod";

import type { Health, RequestClass } from "../scenario/operation.ts";

/**
 * The two request classes, "read" and "write". Reads and writes can have
 * different service times. Defined once, by the scenario schema
 * (scenario/operation.ts), and re-exported here for the components.
 */
export type { RequestClass };

/** A rate per request class, in requests per second. */
export type Rates = Readonly<Record<RequestClass, number>>;

/** A median and a 99th percentile latency, in ms. */
export interface Percentiles {
  readonly p50Ms: number;
  readonly p99Ms: number;
}

/**
 * Latency per request class. Reads and writes share a node's queue, so they
 * wait the same, but their own service times differ (see mixedQueue.ts).
 */
export type ClassLatency = Readonly<Record<RequestClass, Percentiles>>;

/**
 * Health of a node this tick, as set by incidents (see `setHealth` in the
 * scenario operations).
 */
export interface ComponentHealth {
  readonly status: Health;
  /**
   * Share of normal speed the node keeps while degraded, in (0, 1]. 0.5 means
   * every request takes twice as long. Ignored unless `status` is "degraded".
   */
  readonly factor: number;
}

/** Everything a component needs to advance by one tick. */
export interface ComponentStepInput<Config, State> {
  readonly config: Config;
  /** The state returned by the previous tick, or by `initialState`. */
  readonly state: State;
  readonly health: ComponentHealth;
  /** What reaches this component this tick, from upstream. */
  readonly arrivals: Rates;
  /** Length of the tick in seconds (1 in the engine, ADR 0002 item 11). */
  readonly tickSeconds: number;
}

/**
 * What a component reports after one tick. Every number is finite and
 * non-negative.
 *
 * Invariants every component keeps, per request class c:
 *
 * - forwarded.c ≤ served.c. A node only passes on what it accepted.
 * - The node's OWN completions are served.c − forwarded.c: the requests that
 *   end at this node (a cache hit, a database query). The simulation core
 *   counts end-to-end completions as the sum of served − forwarded over all
 *   nodes.
 * - Conservation: arrivals + backlogIn / t = served + failed + backlogOut / t,
 *   where t is tickSeconds. Every request is served, fails or stays queued.
 */
export interface ComponentStepResult<State> {
  /** Pass this into the next tick. Plain JSON data. */
  readonly state: State;
  /**
   * Requests accepted and handled by this node this tick, INCLUDING those it
   * passes on downstream. A load balancer serves everything it forwards; a
   * database forwards nothing.
   */
  readonly served: Rates;
  /** Requests that failed at this component this tick (timed out or refused). */
  readonly failed: Rates;
  /**
   * The part of `served` that this node sends on to its downstream node(s).
   * The simulation core routes it along the node's edges.
   */
  readonly forwarded: Rates;
  /**
   * This component's OWN latency for successful requests, per class, in ms,
   * not including any downstream component. Each class's latency is at most
   * the component's timeout. End-to-end latency is built from these per path
   * and class (ADR 0004).
   */
  readonly latency: ClassLatency;
  /** Arrivals divided by capacity. NOT capped, so it can exceed 1. */
  readonly utilisation: number;
  /** Requests queued at the end of the tick. */
  readonly backlog: number;
  /**
   * Share of the capacity spent on requests whose caller had already given
   * up, between 0 and 1. Left out by components that never waste work.
   */
  readonly wastedShare?: number;
}

/** One kind of component, e.g. "database". */
export interface ComponentType<Config, State> {
  /** Name used in scenarios and the registry, e.g. "database". */
  readonly type: string;
  /** Validates a node's config. A strict object, with defaults where reasonable. */
  readonly configSchema: z.ZodType<Config>;
  /** State before the first tick. Plain JSON data. */
  initialState(config: Config): State;
  /** Advances the component by one tick. Pure: the same input gives the same output. */
  step(input: ComponentStepInput<Config, State>): ComponentStepResult<State>;
  /** ILLUSTRATIVE monthly cost in US dollars, for comparing choices, not real prices. */
  monthlyCostUsd(config: Config): number;
}
