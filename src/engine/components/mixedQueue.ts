// One M/M/c queue that serves both reads and writes.
//
// The queueing maths (queueing.ts) knows only one service time. For a mix of
// classes we use the weighted mean service time (ADR 0002 item 3):
//
//   S = s·Sr + (1 − s)·Sw,   s = share of reads in the work this tick
//
// and then split what was served and what failed between the classes by the
// same share s. This treats the queue as first come, first served with no
// priority for either class.
//
// The work this tick is the backlog left from earlier ticks PLUS this tick's
// arrivals, so s is their combined read share:
//
//   s = (B·sB + λ·t·sA) / (B + λ·t)
//
//   B   backlog at the start of the tick (requests)
//   sB  read share of that backlog (kept in the state)
//   λ·t requests arriving this tick, sA their read share
//
// Whatever is left at the end of the tick is a part of that same mix, so s is
// stored as the read share of the new backlog. Without this, a backlog of
// slow writes followed by a few reads would be served at read speed and
// counted as reads.
//
// Known simplification: within a tick the mix is treated as one blend. FIFO
// order is not modelled, so an old backlog and new arrivals are served (and
// fail) in proportion, not oldest first.

import { queueTick } from "../queueing.ts";
import { clampUnit, cleanRates, positiveOrZero, splitRate, totalRate } from "./rates.ts";
import type { Rates } from "./types.ts";

/** State of a queue. Plain JSON data. */
export interface QueueState {
  /** Requests queued at the end of the last tick. */
  readonly backlog: number;
  /** Share of reads in that backlog, between 0 and 1. */
  readonly backlogReadShare: number;
}

/** An empty queue. With no traffic seen yet, the mix is assumed to be half and half. */
export const EMPTY_QUEUE: QueueState = { backlog: 0, backlogReadShare: 0.5 };

/**
 * A queue state that is safe to compute with. States normally come from
 * `step`, but may also have been through JSON, so a NaN, negative or missing
 * number is read as 0 and the share is clamped into [0, 1].
 */
export function cleanQueueState(state: QueueState): QueueState {
  return { backlog: positiveOrZero(state.backlog), backlogReadShare: clampUnit(state.backlogReadShare) };
}

/**
 * Read share of the work in a tick: the backlog and the arrivals combined.
 * With no work at all, the backlog's share is kept.
 */
export function combinedReadShare(state: QueueState, arrivals: Rates, tickSeconds: number): number {
  const { backlog, backlogReadShare } = cleanQueueState(state);
  const seconds = positiveOrZero(tickSeconds) || 1; // same fallback as queueTick
  const arriving = cleanRates(arrivals);
  const work = backlog + totalRate(arriving) * seconds;
  if (work === 0) return backlogReadShare;
  return clampUnit((backlog * backlogReadShare + arriving.read * seconds) / work);
}

export interface MixedQueueInput {
  /** Number of servers. 0 means no capacity: everything fails fast. */
  readonly servers: number;
  /** Mean service time per class in ms, already adjusted for health. */
  readonly serviceTimeMs: Rates;
  readonly arrivals: Rates;
  readonly state: QueueState;
  readonly tickSeconds: number;
  /** Request timeout in ms. */
  readonly timeoutMs: number;
}

export interface MixedQueueResult {
  readonly state: QueueState;
  readonly served: Rates;
  readonly failed: Rates;
  /** Read share of the work this tick (backlog and arrivals combined). */
  readonly readShare: number;
  /** Median latency of served requests (wait + service), in ms. */
  readonly p50Ms: number;
  /** 99th percentile latency of served requests, in ms. */
  readonly p99Ms: number;
  /** Uncapped utilisation. */
  readonly utilisation: number;
  readonly backlog: number;
}

/** Advances a mixed read/write queue by one tick. */
export function mixedQueueTick(input: MixedQueueInput): MixedQueueResult {
  const arrivals = cleanRates(input.arrivals);
  const state = cleanQueueState(input.state);
  const readShare = combinedReadShare(state, arrivals, input.tickSeconds);

  const result = queueTick({
    servers: input.servers,
    serviceTimeMs: readShare * input.serviceTimeMs.read + (1 - readShare) * input.serviceTimeMs.write,
    arrivalRps: totalRate(arrivals),
    backlog: state.backlog,
    tickSeconds: input.tickSeconds,
    timeoutMs: input.timeoutMs,
  });

  return {
    state: { backlog: result.backlog, backlogReadShare: readShare },
    served: splitRate(result.servedRps, readShare),
    failed: splitRate(result.failedRps, readShare),
    readShare,
    p50Ms: result.p50LatencyMs,
    p99Ms: result.p99LatencyMs,
    utilisation: result.utilisation,
    backlog: result.backlog,
  };
}
