// Cache: answers reads from memory so they do not reach the database.
//
// Convention (see `ComponentStepResult` in types.ts): `served` is everything
// the cache accepted and handled, including what it passes on, and
// `forwarded` is the part of that which goes downstream. Its own completions
// are served − forwarded: the read hits.
//
// Each tick:
// - Reads that HIT are answered by the cache and go no further.
// - Reads that miss, and all writes, are forwarded downstream. Writes go
//   through to the database (write-through).
//
// Effective hit rate (a deliberately simple approximation):
//
//   hit = hitRate × warmth × (1 − writeShare)
//
// Each write invalidates a cached entry, so the more of the traffic is
// writes, the fewer reads find a valid entry. This is why a cache helps
// little under a write-heavy load (engine behaviour 5 in CLAUDE.md). writeShare is the
// share of writes in the work the cache handles this tick, its backlog and
// arrivals combined (see mixedQueue.ts), so it stays right while a backlog
// drains with nothing new arriving.
// Known limit: because invalidation follows the write SHARE, fewer reads
// (e.g. reads shed at the load balancer) also lower the hit rate of the
// reads that remain, which a real cache would not do.
//
// Warmth, in [0, 1], is how full the cache is:
// - it drops to 0 while the cache is down (memory is lost);
// - while up (or degraded) it rises by tickSeconds / warmupSeconds per tick,
//   up to 1. The hit rate in a tick uses the warmth at the START of the tick,
//   so a cache that just came back starts fully cold.
//
// A DOWN cache does not fail requests. The app falls back to the database,
// so the cache is bypassed (the "cold cache" scenario): everything arriving,
// and everything still queued, is passed straight on. By the convention
// above that counts as served and forwarded, with no hits, no failures, no
// latency and no utilisation. The backlog resets to 0.
//
// Its own capacity uses the same fixed-latency queue as the load balancer.

import { z } from "zod";

import { fixedLatencyQueueTick, latencyBelowTimeout } from "./fixedLatencyQueue.ts";
import { healthEffect } from "./health.ts";
import { cleanQueueState, EMPTY_QUEUE, type QueueState } from "./mixedQueue.ts";
import { clampUnit, cleanRates, positiveOrZero, splitRate, ZERO_RATES } from "./rates.ts";
import type { ComponentStepResult, ComponentType, Rates } from "./types.ts";

// ILLUSTRATIVE costs, not real prices. They only make choices comparable.
const COST = {
  /** Monthly base cost of a small managed cache node. */
  baseUsd: 15,
  /** Extra per 1,000 rps of provisioned throughput. */
  per1000RpsUsd: 0.5,
};

export const CacheConfigSchema = z.strictObject({
  /** Share of reads that hit when the cache is warm and there are no writes. */
  hitRate: z.number().min(0).max(1).default(0.9),
  /** Seconds for a cold cache to warm up fully. */
  warmupSeconds: z.number().positive().default(60),
  /** Time a request spends in the cache, in ms. */
  latencyMs: z.number().nonnegative().default(1),
  /** Maximum throughput in requests per second. */
  maxRps: z.number().positive().default(50_000),
  /** How long a request may wait when the cache is saturated, in ms. */
  timeoutMs: z.number().positive().default(30_000),
  /** Whether the cache starts full (warmth 1) or empty (warmth 0). */
  startWarm: z.boolean().default(true),
}).superRefine(latencyBelowTimeout);

export type CacheConfig = z.infer<typeof CacheConfigSchema>;

export interface CacheState extends QueueState {
  /** How full the cache is, from 0 (cold) to 1 (warm). */
  readonly warmth: number;
}

/**
 * The effective hit rate for reads this tick, in [0, 1]. See the comment at
 * the top. All three inputs are shares and are clamped into [0, 1].
 */
export function effectiveHitRate(hitRate: number, warmth: number, writeShare: number): number {
  return clampUnit(hitRate) * clampUnit(warmth) * (1 - clampUnit(writeShare));
}

/**
 * A cache node's warmth, 0 (empty) to 1 (full), read from its stored state,
 * which the core keeps as `unknown`. A missing or invalid warmth counts as 0;
 * one outside [0, 1] is clamped.
 */
export function cacheWarmth(state: unknown): number {
  if (typeof state !== "object" || state === null || !("warmth" in state)) return 0;
  return typeof state.warmth === "number" ? clampUnit(state.warmth) : 0;
}

export const cache: ComponentType<CacheConfig, CacheState> = {
  type: "cache",
  label: "Cache",
  configSchema: CacheConfigSchema,

  initialState: (config) => ({ ...EMPTY_QUEUE, warmth: config.startWarm ? 1 : 0 }),

  step({ config, state: rawState, health, arrivals, tickSeconds }) {
    // States may have been through JSON: guard every number (see registry.ts).
    const state = cleanCacheState(rawState);

    // Down, or degraded to no speed at all (see health.ts).
    if (!healthEffect(health).available) {
      return bypassed(state, cleanRates(arrivals), tickSeconds);
    }

    const result = fixedLatencyQueueTick({
      maxRps: config.maxRps,
      latencyMs: config.latencyMs,
      timeoutMs: config.timeoutMs,
      health,
      arrivals,
      state,
      tickSeconds,
    });

    const hit = effectiveHitRate(config.hitRate, state.warmth, 1 - result.readShare);
    const warmth = Math.min(1, state.warmth + positiveOrZero(tickSeconds) / config.warmupSeconds);

    return {
      state: { ...result.state, warmth },
      served: result.served,
      failed: result.failed,
      // Hits stop here; misses and all writes go on.
      forwarded: { read: result.served.read * (1 - hit), write: result.served.write },
      latency: result.latency,
      utilisation: result.utilisation,
      backlog: result.backlog,
    };
  },

  monthlyCostUsd: (config) => COST.baseUsd + (COST.per1000RpsUsd * config.maxRps) / 1000,
};

/** A cache state that is safe to compute with: warmth in [0, 1], NaN or missing as 0. */
function cleanCacheState(state: CacheState): CacheState {
  return { ...cleanQueueState(state), warmth: clampUnit(state.warmth) };
}

/**
 * A down cache is bypassed: everything arriving and everything still queued
 * is passed on (served = forwarded), nothing fails, and warmth and the
 * backlog reset to 0.
 */
function bypassed(state: CacheState, arrivals: Rates, tickSeconds: number): ComponentStepResult<CacheState> {
  const seconds = positiveOrZero(tickSeconds) || 1;
  const queued = splitRate(state.backlog / seconds, state.backlogReadShare);
  const passedOn: Rates = { read: arrivals.read + queued.read, write: arrivals.write + queued.write };
  return {
    state: { backlog: 0, backlogReadShare: state.backlogReadShare, warmth: 0 },
    served: passedOn,
    failed: ZERO_RATES,
    forwarded: passedOn,
    latency: { read: { p50Ms: 0, p99Ms: 0 }, write: { p50Ms: 0, p99Ms: 0 } },
    utilisation: 0,
    backlog: 0,
  };
}
