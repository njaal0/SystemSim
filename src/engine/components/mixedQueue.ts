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
//
// Latency per class. Both classes wait in the SAME queue, so they share one
// wait; only their own service time differs. The queue runs at the blended
// service time S (that is what sets how long the queue is), and queueTick
// reports latency = wait + S. So, for each percentile:
//
//   wait       = max(0, queue latency − S)
//   latency.c  = min(T, wait + S_c)          T = the timeout
//
// A database with reads of 5 ms and writes of 20 ms at low load (no wait)
// reports 5 ms for reads and 20 ms for writes, not one blend of the two.
// The cap at T is applied per class: a write slower than the blend could
// otherwise come out above the timeout. (queueTick caps at T as well, so
// once its latency hits T the wait above is T − S, a lower bound.)
//
// Like queueTick, this adds a wait percentile to a MEAN service time. Below
// the cap, the served-weighted mean of the two class latencies is therefore
// exactly the queue's own latency, wait + S.

import { queueTick, sanitiseTimeoutMs } from "../queueing.ts";
import { clampUnit, cleanRates, positiveOrZero, splitRate, totalRate } from "./rates.ts";
import type { ClassLatency, Percentiles, Rates } from "./types.ts";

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
function combinedReadShare(state: QueueState, arrivals: Rates, tickSeconds: number): number {
  const { backlog, backlogReadShare } = cleanQueueState(state);
  const seconds = positiveOrZero(tickSeconds) || 1; // same fallback as queueTick
  const arriving = cleanRates(arrivals);
  const work = backlog + totalRate(arriving) * seconds;
  if (work === 0) return backlogReadShare;
  return clampUnit((backlog * backlogReadShare + arriving.read * seconds) / work);
}

interface MixedQueueInput {
  /** Number of servers. 0 means no capacity: everything fails fast. */
  readonly servers: number;
  /** Mean service time per class in ms, already adjusted for health. */
  readonly serviceTimeMs: Rates;
  readonly arrivals: Rates;
  readonly state: QueueState;
  readonly tickSeconds: number;
  /** Request timeout in ms. */
  readonly timeoutMs: number;
  /** Share of a timed-out request's work the servers still do; see `QueueTickInput`. Default 0. */
  readonly abandonedWorkShare?: number;
}

export interface MixedQueueResult {
  readonly state: QueueState;
  readonly served: Rates;
  readonly failed: Rates;
  /** Read share of the work this tick (backlog and arrivals combined). */
  readonly readShare: number;
  /** The shared queue wait of served requests, in ms (0 when nothing can be served). */
  readonly wait: Percentiles;
  /** Latency of served requests per class, wait + that class's service time, in ms. */
  readonly latency: ClassLatency;
  /** Uncapped utilisation. */
  readonly utilisation: number;
  readonly backlog: number;
  /** Share of the capacity spent on requests that had already timed out, 0 to 1. */
  readonly wastedShare: number;
}

/** Advances a mixed read/write queue by one tick. */
export function mixedQueueTick(input: MixedQueueInput): MixedQueueResult {
  const arrivals = cleanRates(input.arrivals);
  const state = cleanQueueState(input.state);
  const readShare = combinedReadShare(state, arrivals, input.tickSeconds);

  const blendedServiceMs = readShare * input.serviceTimeMs.read + (1 - readShare) * input.serviceTimeMs.write;
  const result = queueTick({
    servers: input.servers,
    serviceTimeMs: blendedServiceMs,
    arrivalRps: totalRate(arrivals),
    backlog: state.backlog,
    tickSeconds: input.tickSeconds,
    timeoutMs: input.timeoutMs,
    abandonedWorkShare: input.abandonedWorkShare ?? 0,
  });

  // No capacity: nothing is served, so there is no wait and no latency.
  const canServe = result.capacityRps > 0;
  const waitOf = (queueLatencyMs: number): number => (canServe ? Math.max(0, queueLatencyMs - blendedServiceMs) : 0);
  const wait: Percentiles = { p50Ms: waitOf(result.p50LatencyMs), p99Ms: waitOf(result.p99LatencyMs) };

  const timeoutMs = sanitiseTimeoutMs(input.timeoutMs); // the same cap queueTick uses
  const classLatency = (serviceMs: number): Percentiles =>
    canServe
      ? { p50Ms: Math.min(timeoutMs, wait.p50Ms + serviceMs), p99Ms: Math.min(timeoutMs, wait.p99Ms + serviceMs) }
      : { p50Ms: 0, p99Ms: 0 };

  return {
    state: { backlog: result.backlog, backlogReadShare: readShare },
    served: splitRate(result.servedRps, readShare),
    failed: splitRate(result.failedRps, readShare),
    readShare,
    wait,
    latency: { read: classLatency(input.serviceTimeMs.read), write: classLatency(input.serviceTimeMs.write) },
    utilisation: result.utilisation,
    backlog: result.backlog,
    wastedShare: result.wastedShare,
  };
}
