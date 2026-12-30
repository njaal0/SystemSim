// Queueing math for one component (ADR 0002, items 3 to 7).
//
// Every function here is pure: plain numbers or plain objects in, plain
// objects out, no hidden state. Units: times in milliseconds (ms), rates in
// requests per second (rps), backlogs in requests, tick length in seconds.
//
// Notation used in the comments:
//   c  number of servers
//   S  mean service time of one request
//   μ  service rate of one server = 1 / S
//   κ  capacity of the component = c · μ (requests per second)
//   λ  arrival rate
//   a  offered load in Erlangs = λ / μ
//   ρ  utilisation = λ / κ = a / c
//   C  Erlang C: the probability that an arriving request has to wait
//   W  the time a request waits in the queue before a server picks it up

import { positiveOrZero } from "./components/rates.ts";

/**
 * Utilisation cap for the steady-state formula (ADR 0002 item 6). At ρ ≥ 1
 * the M/M/c queue has no steady state and its waits are infinite, so the
 * formula is evaluated with ρ at most 0.98 and the backlog model takes over.
 */
export const RHO_MAX = 0.98;

/**
 * Ceiling for all latencies, and the timeout used when the given timeout is
 * not a valid number (Infinity, NaN or negative, meaning "no timeout"). One hour
 * is far beyond any request timeout in a real system, and keeps every output
 * finite.
 */
export const MAX_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * Highest `abandonedWorkShare` that `queueTick` accepts. At 1, a timed-out
 * request would cost as much as a served one, and the formula in
 * `overflowWithWastedWork` would divide by zero.
 */
export const MAX_ABANDONED_WORK_SHARE = 0.9;

/** Highest percentile accepted by `waitPercentileMs`. p = 1 would be infinite. */
const MAX_PERCENTILE = 0.999999;

/**
 * Erlang C: the probability that a request arriving at an M/M/c queue has to
 * wait, because all c servers are busy.
 *
 * The textbook formula uses a^c / c!, which overflows for large c. Instead we
 * use the Erlang B recurrence, whose values always stay between 0 and 1:
 *
 *   B(0) = 1
 *   B(k) = a·B(k−1) / (k + a·B(k−1))
 *
 * and then convert Erlang B to Erlang C:
 *
 *   C = c·B / (c − a·(1 − B))
 *
 * This takes at most c steps and is stable for thousands of servers, including a
 * close to c.
 *
 * Once k is past a, each step multiplies B by less than a / k, so for a
 * far below c, B underflows to exactly 0 long before k reaches c (after
 * about 180 steps for a = 1). From then on every step gives 0 again and the
 * result is 0, so the loop stops there: same result, bit for bit.
 *
 * Edge cases: with no servers, or a ≥ c (the queue is at or above capacity),
 * every request waits, so the result is 1. With no load the result is 0.
 * Fractional server counts are rounded down; invalid inputs count as 0.
 */
export function erlangC(servers: number, offeredLoad: number): number {
  const c = Math.floor(positiveOrZero(servers));
  const a = positiveOrZero(offeredLoad);
  if (c === 0 || a >= c) return 1;
  if (a === 0) return 0;

  let b = 1;
  for (let k = 1; k <= c; k++) {
    b = (a * b) / (k + a * b);
    if (b === 0) return 0;
  }
  return (c * b) / (c - a * (1 - b));
}

/**
 * Above this many servers, `mmcQueue` takes the wait probability as 0
 * instead of running the Erlang C recurrence, which takes one step per
 * server. The component configs allow at most MAX_SERVERS (1024, in
 * scenario/limits.ts), so this only matters for a hand-edited revived state,
 * where a count such as 1e15 would otherwise never finish a tick.
 *
 * Why 0 is right there: mmcQueue evaluates Erlang C at ρ ≤ RHO_MAX. At a
 * fixed ρ, Erlang C falls as c grows, and at a fixed c it rises with ρ, so
 * for c above this cap the true value is below C(100,000 servers, ρ = 0.98)
 * ≈ 1e−10 (a test checks it). Every output that uses it (wait percentiles
 * and the timeout share) changes by no more than that.
 */
export const ERLANG_C_MAX_SERVERS = 100_000;

/**
 * Capacity κ = c / S in requests per second (ADR 0002 item 3). It is 0 when
 * there are no servers or the service time is not a finite number above 0, so
 * a misconfigured component shows up as a down component, not as NaN.
 */
export function capacityRps(servers: number, serviceTimeMs: number): number {
  const c = Math.floor(positiveOrZero(servers));
  const serviceSeconds = positiveOrZero(serviceTimeMs) / 1000;
  if (c === 0 || serviceSeconds === 0) return 0;
  const capacity = c / serviceSeconds;
  return Number.isFinite(capacity) ? capacity : 0;
}

/**
 * Steady-state view of an M/M/c queue, evaluated with ρ capped at RHO_MAX.
 * All fields are finite numbers.
 */
interface MmcQueue {
  /** Mean service time S in ms. */
  readonly serviceTimeMs: number;
  /** Capacity κ = c / S in rps. */
  readonly capacityRps: number;
  /** ρ = λ / κ, NOT capped, so it can exceed 1. It is 0 when κ is 0. */
  readonly utilisation: number;
  /** Erlang C at the capped utilisation: the chance that a request waits. */
  readonly waitProbability: number;
  /**
   * Decay rate of the wait tail, cμ − λ, in 1/s, at the capped utilisation:
   * P(W > t) = C · e^(−decay · t).
   */
  readonly tailDecayPerSecond: number;
  /** Median wait in ms. */
  readonly p50WaitMs: number;
  /** 99th percentile wait in ms. */
  readonly p99WaitMs: number;
  /** Median latency = p50 wait + mean service time, in ms. */
  readonly p50LatencyMs: number;
  /** 99th percentile latency = p99 wait + mean service time, in ms. */
  readonly p99LatencyMs: number;
}

/**
 * The p-th percentile of the wait W, in ms.
 *
 * In M/M/c, P(W > t) = C · e^(−(cμ − λ)·t). Setting this equal to 1 − p and
 * solving for t gives
 *
 *   t = ln(C / (1 − p)) / (cμ − λ)
 *
 * If 1 − C ≥ p, at least a share p of requests do not wait at all, so the
 * percentile is 0. p is clamped to [0, 0.999999].
 */
export function waitPercentileMs(
  queue: Pick<MmcQueue, "waitProbability" | "tailDecayPerSecond">,
  p: number,
): number {
  const percentile = Math.min(positiveOrZero(p), MAX_PERCENTILE);
  const c = queue.waitProbability;
  const decay = queue.tailDecayPerSecond;
  if (decay <= 0 || 1 - c >= percentile) return 0;
  return (Math.log(c / (1 - percentile)) / decay) * 1000;
}

/**
 * Evaluates an M/M/c queue in steady state.
 *
 * The formula is evaluated at min(λ, RHO_MAX · κ), so the result is always
 * finite. Above RHO_MAX the waits stop growing here; the backlog model in
 * `queueTick` adds the extra wait (ADR 0002 item 6).
 *
 * Known inconsistency (listed on the assumptions page): the waits assume
 * exponential service times, as M/M/c does, but latency adds the MEAN service
 * time as if every request took exactly that long. This understates the
 * spread of latency, most of all at low load, where service time dominates.
 *
 * A component with zero capacity has no queue to describe; it returns zero
 * waits with C = 1. `queueTick` handles that case before calling this.
 */
export function mmcQueue(servers: number, serviceTimeMs: number, arrivalRps: number): MmcQueue {
  const c = Math.floor(positiveOrZero(servers));
  const serviceMs = positiveOrZero(serviceTimeMs);
  const arrivals = positiveOrZero(arrivalRps);
  const capacity = capacityRps(c, serviceMs);

  if (capacity === 0) {
    return {
      serviceTimeMs: serviceMs,
      capacityRps: 0,
      utilisation: 0,
      waitProbability: 1,
      tailDecayPerSecond: 0,
      p50WaitMs: 0,
      p99WaitMs: 0,
      p50LatencyMs: serviceMs,
      p99LatencyMs: serviceMs,
    };
  }

  const cappedArrivals = Math.min(arrivals, RHO_MAX * capacity);
  const serviceRatePerServer = capacity / c; // μ, per second
  // Beyond ERLANG_C_MAX_SERVERS the recurrence would take too long, and the
  // result at ρ ≤ RHO_MAX is below 1e−10 anyway.
  const waitProbability = c > ERLANG_C_MAX_SERVERS ? 0 : erlangC(c, cappedArrivals / serviceRatePerServer);
  const tailDecayPerSecond = capacity - cappedArrivals; // cμ − λ, at least 2% of κ
  const tail = { waitProbability, tailDecayPerSecond };
  const p50WaitMs = waitPercentileMs(tail, 0.5);
  const p99WaitMs = waitPercentileMs(tail, 0.99);

  return {
    serviceTimeMs: serviceMs,
    capacityRps: capacity,
    utilisation: arrivals / capacity,
    waitProbability,
    tailDecayPerSecond,
    p50WaitMs,
    p99WaitMs,
    p50LatencyMs: p50WaitMs + serviceMs,
    p99LatencyMs: p99WaitMs + serviceMs,
  };
}

/**
 * Share of requests whose latency (wait + mean service time) exceeds the
 * timeout, from the steady-state wait distribution:
 *
 *   P(W + S > T) = P(W > T − S) = C · e^(−(cμ − λ)·(T − S))
 *
 * If T < S, every request times out, so the result is 1. A component with
 * zero capacity also gives 1.
 */
export function timeoutFraction(
  queue: Pick<MmcQueue, "capacityRps" | "serviceTimeMs" | "waitProbability" | "tailDecayPerSecond">,
  timeoutMs: number,
): number {
  if (queue.capacityRps === 0) return 1;
  const slackSeconds = (sanitiseTimeoutMs(timeoutMs) - queue.serviceTimeMs) / 1000;
  if (slackSeconds < 0) return 1;
  return Math.min(1, queue.waitProbability * Math.exp(-queue.tailDecayPerSecond * slackSeconds));
}

/**
 * The plain backlog step (ADR 0002 item 5):
 *
 *   newBacklog = max(0, backlog + (arrivals − capacity) × tickSeconds)
 *
 * Invalid inputs count as 0.
 */
export function stepBacklog(
  backlog: number,
  arrivalRps: number,
  capacity: number,
  tickSeconds: number,
): number {
  const next =
    positiveOrZero(backlog) +
    (positiveOrZero(arrivalRps) - positiveOrZero(capacity)) * positiveOrZero(tickSeconds);
  return Math.max(0, next);
}

/**
 * Extra wait caused by the backlog, backlog / capacity, in ms. Returns 0 for
 * an empty backlog and MAX_TIMEOUT_MS when there is a backlog but no
 * capacity to work it off.
 */
export function backlogWaitMs(backlog: number, capacity: number): number {
  const queued = positiveOrZero(backlog);
  const rate = positiveOrZero(capacity);
  if (queued === 0) return 0;
  if (rate === 0) return MAX_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, (queued / rate) * 1000);
}

/**
 * Timeout in ms, at most MAX_TIMEOUT_MS. NaN, negative values and Infinity
 * mean "no timeout" and give MAX_TIMEOUT_MS.
 */
export function sanitiseTimeoutMs(timeoutMs: number): number {
  return timeoutMs >= 0 ? Math.min(MAX_TIMEOUT_MS, timeoutMs) : MAX_TIMEOUT_MS;
}

/** Bisection steps for `randomTimeoutShare`: relative precision 2^−40 ≈ 1e−12, a fixed count so it is deterministic. */
const BISECTION_STEPS = 40;

/**
 * Share f of arrivals that time out because of the random M/M/c wait.
 *
 * The requests that time out don't occupy servers, so the tail must be
 * evaluated at the load that is actually carried, λ·(1 − f), not at the
 * offered load λ. That makes f a fixed point:
 *
 *   f = timeoutFraction(mmcQueue(c, S, λ·(1 − f)), T)
 *
 * The tail grows with load, so g(f) = f − tail(λ·(1 − f)) is strictly
 * increasing. It therefore has exactly one root, which we find by bisection.
 * The root lies in [0, tail(λ)], because g(0) ≤ 0 and g(tail(λ)) ≥ 0.
 * Bisecting that interval, rather than [0, 1], keeps tiny shares accurate.
 */
function randomTimeoutShare(
  servers: number,
  serviceTimeMs: number,
  arrivalRps: number,
  timeoutMs: number,
): number {
  const tail = (f: number): number =>
    timeoutFraction(mmcQueue(servers, serviceTimeMs, arrivalRps * (1 - f)), timeoutMs);
  let low = 0;
  let high = tail(0);
  for (let i = 0; i < BISECTION_STEPS; i++) {
    const mid = (low + high) / 2;
    if (mid < tail(mid)) low = mid;
    else high = mid;
  }
  return high;
}

/**
 * Splits the requests that leave the queue in an overloaded tick into served
 * and timed out, when timed-out requests cost the servers work too (ADR 0002
 * item 7).
 *
 *   E  requests that must leave the queue this tick: all that does not fit
 *      within the horizon H
 *   K  work the servers can do this tick, κ·t, counted in full requests
 *   w  share of a full request's work spent on one that times out
 *
 * Every request that leaves is served or has failed, and together they use
 * all of the servers' time:
 *
 *   served + failed     = E
 *   served + w · failed = K
 *
 * Solving the two gives served = (K − w·E) / (1 − w). So every extra request
 * lowers the number served, by w / (1 − w): goodput FALLS as load rises. Once
 * w·E ≥ K, the servers only do work nobody is waiting for, and serve nothing.
 *
 * Only called when E > K. At E = K it gives served = K and failed = 0, the
 * same as a queue without overflow, so there is no jump. The limits on both
 * results also keep rounding, right at E = K, from giving served > K or
 * failed < 0.
 */
function overflowWithWastedWork(
  leaving: number,
  capacityRequests: number,
  abandonedWorkShare: number,
): { served: number; failed: number } {
  const solved = (capacityRequests - abandonedWorkShare * leaving) / (1 - abandonedWorkShare);
  const served = Math.min(capacityRequests, Math.max(0, solved));
  return { served, failed: Math.max(0, leaving - served) };
}

/** Inputs for one component in one tick. */
export interface QueueTickInput {
  /** Number of servers c. Fractions are rounded down. */
  readonly servers: number;
  /** Mean service time S in ms. */
  readonly serviceTimeMs: number;
  /** Arrival rate λ this tick, in rps. */
  readonly arrivalRps: number;
  /** Requests queued at the end of the previous tick. */
  readonly backlog: number;
  /** Length of a tick in seconds (1 in the engine, ADR 0002 item 11). */
  readonly tickSeconds: number;
  /** Request timeout T in ms. Infinity, NaN or negative means no timeout (MAX_TIMEOUT_MS). */
  readonly timeoutMs: number;
  /**
   * Share w of a request's service time that the servers still spend on it
   * when it times out as overflow (step 3 of `queueTick`). 0 (the default)
   * means that timed-out work is free. At most MAX_ABANDONED_WORK_SHARE.
   */
  readonly abandonedWorkShare?: number;
}

/**
 * Result for one component in one tick. Every field is a finite number.
 * Latency percentiles describe successful requests only.
 */
export interface QueueTickResult {
  /** κ in rps. */
  readonly capacityRps: number;
  /** ρ = λ / κ, NOT capped, so it can exceed 1. 0 when κ is 0. */
  readonly utilisation: number;
  /** Requests completed per second, at most κ. */
  readonly servedRps: number;
  /** Requests that failed per second: timed out, expired in the backlog, or refused. */
  readonly failedRps: number;
  /** Share of this tick's arrivals that failed, between 0 and 1. */
  readonly timeoutFraction: number;
  /**
   * Share of the capacity spent on requests that had already timed out,
   * between 0 and 1. Always 0 when abandonedWorkShare is 0.
   */
  readonly wastedShare: number;
  /** Requests queued at the end of this tick. Pass it into the next tick. */
  readonly backlog: number;
  /** Wait caused by the backlog at the end of the tick, in ms. */
  readonly backlogWaitMs: number;
  /** Median latency of served requests in ms, at most the timeout. 0 if none can be served. */
  readonly p50LatencyMs: number;
  /** 99th percentile latency of served requests in ms, at most the timeout. 0 if none can be served. */
  readonly p99LatencyMs: number;
}

/**
 * Advances one component by one tick: joins the steady-state M/M/c model and
 * the backlog model, and applies timeouts (ADR 0002 items 4 to 7).
 *
 * Latency = steady-state latency at the carried load (ρ capped at RHO_MAX)
 * + backlog wait, capped at the timeout. The backlog is 0 at the moment ρ
 * first reaches RHO_MAX, so the latency has no jump there.
 *
 * Timeouts, in the order they are applied:
 *
 * 1. Expired backlog. A request that waits longer than T − S cannot finish
 *    in time, so the backlog can hold at most H = κ · (T − S) requests that
 *    are still worth serving. Any backlog beyond H (for example after
 *    capacity drops suddenly) has timed out: it counts as failed and leaves
 *    the queue (ADR 0002 item 7).
 *
 * 2. The random part. Even without a backlog, some arrivals wait longer than
 *    T − S because M/M/c waits are random. That share f is P(W + S > T),
 *    evaluated at the carried load λ·(1 − f) (see `randomTimeoutShare`).
 *    These requests leave before they are served. The backlog wait is NOT
 *    included here; feeding it back would make the backlog swing from tick to
 *    tick. The price is that timeouts are slightly understated while a
 *    backlog exists but is below H.
 *
 * 3. Overflow. The remaining arrivals go through the backlog step. Whatever
 *    would push the backlog beyond H times out instead. In a sustained
 *    overload the backlog settles at H, the component serves κ and the rest
 *    fails.
 *
 *    With abandonedWorkShare w > 0, each request that overflows also uses up
 *    w of a request's service time: the server works on it before noticing
 *    that nobody is waiting. That leaves less than κ for the others (see
 *    `overflowWithWastedWork`), and is what lets retries keep a component
 *    down after the cause is gone. The backlog still settles at H.
 *
 * Only the overflow can cost work. Requests that expire in the backlog (1)
 * or time out at random (2) are always free, a simplification that
 * understates the waste.
 *
 * Every step changes continuously with its inputs, so the output has no jumps.
 *
 * Zero capacity (no servers, or the component is down): fail fast. A down
 * component refuses connections at once, which lets callers retry (ADR 0002
 * item 8). All arrivals fail, the old backlog is lost and counts as failed,
 * and the backlog resets to 0. Latency is 0 because nothing is served.
 *
 * Invalid inputs (NaN, negative, ±Infinity) count as 0, except the timeout
 * (see `QueueTickInput`) and tickSeconds, which falls back to 1 second. An
 * abandonedWorkShare above its maximum is lowered to it.
 */
export function queueTick(input: QueueTickInput): QueueTickResult {
  const arrivals = positiveOrZero(input.arrivalRps);
  const startBacklog = positiveOrZero(input.backlog);
  const tickSeconds = positiveOrZero(input.tickSeconds) || 1;
  const timeoutMs = sanitiseTimeoutMs(input.timeoutMs);
  const capacity = capacityRps(input.servers, input.serviceTimeMs);
  const abandonedWorkShare = Math.min(MAX_ABANDONED_WORK_SHARE, positiveOrZero(input.abandonedWorkShare ?? 0));
  const utilisation = capacity > 0 ? arrivals / capacity : 0;

  if (capacity === 0) {
    return {
      capacityRps: 0,
      utilisation: 0,
      servedRps: 0,
      failedRps: arrivals + startBacklog / tickSeconds,
      timeoutFraction: arrivals > 0 ? 1 : 0,
      wastedShare: 0, // no servers, so no work to waste
      backlog: 0,
      backlogWaitMs: 0,
      p50LatencyMs: 0,
      p99LatencyMs: 0,
    };
  }

  // 1. Expired backlog: anything beyond the horizon H has already timed out.
  const serviceMs = positiveOrZero(input.serviceTimeMs);
  const horizon = (capacity * Math.max(0, timeoutMs - serviceMs)) / 1000;
  const expired = Math.max(0, startBacklog - horizon);
  const backlog = startBacklog - expired;

  // 2. The random part, at the load the servers actually carry.
  const share = randomTimeoutShare(input.servers, serviceMs, arrivals, timeoutMs);
  const randomTimeoutRps = arrivals * share;
  const admittedRps = arrivals - randomTimeoutRps;

  // 3. Backlog step on the admitted requests, then cut off at the horizon.
  const uncapped = stepBacklog(backlog, admittedRps, capacity, tickSeconds);
  const newBacklog = Math.min(uncapped, horizon);

  // Conservation: backlog + admitted · t = served · t + newBacklog + overflow.
  let overflow = Math.max(0, uncapped - horizon);
  let servedRps = Math.min(capacity, admittedRps + backlog / tickSeconds);
  let wastedShare = 0;
  if (overflow > 0 && abandonedWorkShare > 0) {
    const capacityRequests = capacity * tickSeconds;
    const leaving = backlog + admittedRps * tickSeconds - horizon;
    const split = overflowWithWastedWork(leaving, capacityRequests, abandonedWorkShare);
    overflow = split.failed;
    servedRps = split.served / tickSeconds;
    wastedShare = Math.min(1, (abandonedWorkShare * overflow) / capacityRequests);
  }
  const arrivalsFailedRps = randomTimeoutRps + overflow / tickSeconds;

  // Latency of the requests that did NOT time out. Among those, the wait is
  // the M/M/c wait conditioned on W <= T - S. Since P(W > T - S) = share at
  // the carried load, the p-th percentile of successful requests is the
  // p · (1 - share)-th percentile of all requests. Without this, p99 would
  // sit at exactly T as soon as more than 1% of requests time out.
  const queue = mmcQueue(input.servers, serviceMs, admittedRps);
  const waitMs = backlogWaitMs(newBacklog, capacity);
  const successLatencyMs = (p: number): number =>
    Math.min(timeoutMs, serviceMs + waitPercentileMs(queue, p * (1 - share)) + waitMs);
  return {
    capacityRps: capacity,
    utilisation,
    servedRps,
    failedRps: arrivalsFailedRps + expired / tickSeconds,
    timeoutFraction: arrivals > 0 ? Math.min(1, arrivalsFailedRps / arrivals) : 0,
    wastedShare,
    backlog: newBacklog,
    backlogWaitMs: waitMs,
    p50LatencyMs: successLatencyMs(0.5),
    p99LatencyMs: successLatencyMs(0.99),
  };
}
