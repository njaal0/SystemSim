import { describe, expect, it } from "vitest";

import { MAX_SERVERS } from "./scenario/limits.ts";
import {
  ERLANG_C_MAX_SERVERS,
  MAX_ABANDONED_WORK_SHARE,
  MAX_TIMEOUT_MS,
  RHO_MAX,
  backlogWaitMs,
  capacityRps,
  erlangC,
  mmcQueue,
  queueTick,
  stepBacklog,
  timeoutFraction,
  waitPercentileMs,
  type QueueTickInput,
  type QueueTickResult,
} from "./queueing.ts";

/** Direct Erlang C formula with factorials. Only safe for small c. */
function erlangCDirect(c: number, a: number): number {
  let factorial = 1;
  let sum = 0;
  for (let k = 0; k < c; k++) {
    if (k > 0) factorial *= k;
    sum += a ** k / factorial;
  }
  const cFactorial = factorial * c;
  const top = (a ** c / cFactorial) * (c / (c - a));
  return top / (sum + top);
}

/** A tick with defaults: 10 servers at 50 ms (capacity 200 rps), 1 s ticks. */
function tick(overrides: Partial<QueueTickInput>): QueueTickResult {
  return queueTick({
    servers: 10,
    serviceTimeMs: 50,
    arrivalRps: 0,
    backlog: 0,
    tickSeconds: 1,
    timeoutMs: 60_000,
    ...overrides,
  });
}

function expectAllFinite(result: QueueTickResult): void {
  for (const value of Object.values(result)) {
    expect(Number.isFinite(value)).toBe(true);
  }
}

describe("erlangC", () => {
  it("gives 0.5 for one server at half load", () => {
    expect(erlangC(1, 0.5)).toBeCloseTo(0.5, 10);
  });

  it.each([
    [2, 1],
    [3, 2.5],
    [5, 4],
    [10, 8],
    [10, 9.5],
    [15, 12],
  ])("matches the direct formula within 1e-9 relative for c=%i, a=%f", (c, a) => {
    const expected = erlangCDirect(c, a);
    expect(Math.abs(erlangC(c, a) - expected) / expected).toBeLessThan(1e-9);
  });

  it("stays stable for 1,000 servers close to full load", () => {
    const loads = [900, 980, 999, 999.9];
    const values = loads.map((a) => erlangC(1000, a));
    for (const value of values) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThan(1);
    }
    // More load means a higher chance of waiting.
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeGreaterThan(values[i - 1] ?? Infinity);
    }
  });

  it("handles the edges", () => {
    expect(erlangC(4, 0)).toBe(0);
    expect(erlangC(4, 4)).toBe(1);
    expect(erlangC(4, 10)).toBe(1);
    expect(erlangC(0, 1)).toBe(1);
    expect(erlangC(Number.NaN, 1)).toBe(1);
    expect(erlangC(4, Number.NaN)).toBe(0);
  });

  // The loop stops once B underflows to 0, which gives the same 0 the full
  // loop would: this is what makes a light load on many servers cheap.
  it("gives exactly 0 for a light load on many servers, and quickly", { timeout: 1000 }, () => {
    expect(erlangC(1024, 1)).toBe(0);
    expect(erlangC(1e15, 100)).toBe(0);
  });
});

// mmcQueue skips the recurrence above ERLANG_C_MAX_SERVERS and takes C as 0.
// That is only honest if the true value there is negligible: Erlang C at
// ρ ≤ RHO_MAX falls as c grows, so the value at the cap bounds all above it.
describe("the Erlang C guard", () => {
  it("sits far above the component configs' MAX_SERVERS", () => {
    expect(MAX_SERVERS).toBeLessThan(ERLANG_C_MAX_SERVERS);
  });

  it("drops a wait probability below 1e-10 at the cap", () => {
    const atCap = erlangC(ERLANG_C_MAX_SERVERS, RHO_MAX * ERLANG_C_MAX_SERVERS);
    expect(atCap).toBeGreaterThan(0);
    expect(atCap).toBeLessThan(1e-10);
    // ...and Erlang C at ρ = RHO_MAX does fall with c.
    expect(erlangC(ERLANG_C_MAX_SERVERS / 10, (RHO_MAX * ERLANG_C_MAX_SERVERS) / 10)).toBeGreaterThan(atCap);
  });

  it("gives a finite queue with no wait for 1e15 servers at the highest utilisation, quickly", { timeout: 1000 }, () => {
    // S = 10 ms, so κ = 1e17 rps; arrivals far above RHO_MAX·κ.
    const queue = mmcQueue(1e15, 10, 1e18);
    for (const value of Object.values(queue)) expect(Number.isFinite(value)).toBe(true);
    expect(queue.waitProbability).toBe(0);
    expect(queue.p99WaitMs).toBe(0);
  });
});

describe("mmcQueue and percentiles", () => {
  it("matches the M/M/1 formulas", () => {
    // M/M/1 with S = 100 ms at ρ = 0.5: C = 0.5, decay = 5/s.
    const queue = mmcQueue(1, 100, 5);
    expect(queue.capacityRps).toBe(10);
    expect(queue.utilisation).toBeCloseTo(0.5, 10);
    expect(queue.waitProbability).toBeCloseTo(0.5, 10);
    expect(queue.tailDecayPerSecond).toBeCloseTo(5, 10);
    // Half the requests do not wait, so the median wait is 0.
    expect(queue.p50WaitMs).toBe(0);
    // p99: ln(0.5 / 0.01) / 5 s.
    expect(queue.p99WaitMs).toBeCloseTo((Math.log(50) / 5) * 1000, 6);
    expect(queue.p99LatencyMs).toBeCloseTo(queue.p99WaitMs + 100, 6);
  });

  it("caps the formula at RHO_MAX but reports the real utilisation", () => {
    const atCap = mmcQueue(4, 10, RHO_MAX * 400);
    const above = mmcQueue(4, 10, 600);
    expect(above.utilisation).toBeCloseTo(1.5, 10);
    expect(above.p99WaitMs).toBeCloseTo(atCap.p99WaitMs, 6);
  });

  it("clamps the percentile so it stays finite", () => {
    const queue = mmcQueue(1, 100, 9);
    expect(Number.isFinite(waitPercentileMs(queue, 1))).toBe(true);
    expect(waitPercentileMs(queue, Number.NaN)).toBe(0);
  });

  it("computes capacity as servers / service time", () => {
    expect(capacityRps(10, 50)).toBe(200);
    expect(capacityRps(0, 50)).toBe(0);
    expect(capacityRps(3, 0)).toBe(0);
    expect(capacityRps(3, Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("latency below capacity [behaviour 1]", () => {
  it("rises faster than linearly as utilisation approaches 1", () => {
    const rhos = [0.5, 0.8, 0.9, 0.95];
    const p99s = rhos.map((rho) => tick({ arrivalRps: rho * 200 }).p99LatencyMs);
    const increments = p99s.slice(1).map((p99, i) => p99 - (p99s[i] ?? 0));
    expect(increments.every((step) => step > 0)).toBe(true);
    for (let i = 1; i < increments.length; i++) {
      expect(increments[i]).toBeGreaterThan(increments[i - 1] ?? Infinity);
    }
  });

  it("is just the service time with no arrivals", () => {
    const result = tick({ arrivalRps: 0 });
    expect(result.p50LatencyMs).toBe(50);
    expect(result.p99LatencyMs).toBe(50);
    expect(result.servedRps).toBe(0);
    expect(result.failedRps).toBe(0);
    expect(result.timeoutFraction).toBe(0);
  });
});

/** |a − b| / |b|, or |a − b| when b is 0. */
function relativeChange(a: number, b: number): number {
  return Math.abs(a - b) / (Math.abs(b) || 1);
}

describe("continuity", () => {
  it.each([200, 1000, 60_000])("has no jump at ρ = RHO_MAX (T = %i ms)", (timeoutMs) => {
    const atCap = RHO_MAX * 200;
    const below = tick({ arrivalRps: atCap - 1e-6, timeoutMs });
    const above = tick({ arrivalRps: atCap + 1e-6, timeoutMs });
    for (const key of ["p50LatencyMs", "p99LatencyMs", "servedRps", "failedRps", "backlog"] as const) {
      expect(relativeChange(above[key], below[key])).toBeLessThan(1e-4);
    }
  });

  it("has no jump between an empty and a tiny backlog", () => {
    const empty = tick({ arrivalRps: 150, timeoutMs: 1000 });
    const tiny = tick({ arrivalRps: 150, timeoutMs: 1000, backlog: 1e-9 });
    for (const key of ["p50LatencyMs", "p99LatencyMs", "servedRps", "failedRps", "backlog"] as const) {
      expect(Math.abs(tiny[key] - empty[key])).toBeLessThan(1e-6);
    }
  });

  it("has no jump when the backlog crosses the timeout horizon", () => {
    // H = κ · (T − S) = 200 · 0.95 s = 190 requests.
    const below = tick({ arrivalRps: 100, timeoutMs: 1000, backlog: 190 - 1e-6 });
    const above = tick({ arrivalRps: 100, timeoutMs: 1000, backlog: 190 + 1e-6 });
    for (const key of ["p99LatencyMs", "servedRps", "failedRps", "backlog", "timeoutFraction"] as const) {
      expect(Math.abs(above[key] - below[key])).toBeLessThan(1e-5);
    }
  });

  it.each([200, 1000])("changes p99 and served smoothly for λ in [0.9κ, 1.5κ] (T = %i ms)", (timeoutMs) => {
    const step = 0.1;
    let previous = tick({ arrivalRps: 180, timeoutMs });
    for (let arrivalRps = 180 + step; arrivalRps <= 300; arrivalRps += step) {
      const result = tick({ arrivalRps, timeoutMs });
      expect(Math.abs(result.p99LatencyMs - previous.p99LatencyMs)).toBeLessThan(10);
      // Served can grow at most as fast as the arrivals.
      expect(Math.abs(result.servedRps - previous.servedRps)).toBeLessThanOrEqual(step + 1e-9);
      previous = result;
    }
  });

  it("does not oscillate when the service time wobbles between 50 and 50.01 ms", () => {
    let backlog = 0;
    const failed: number[] = [];
    for (let i = 0; i < 20; i++) {
      const serviceTimeMs = i % 2 === 0 ? 50 : 50.01;
      const result = tick({ arrivalRps: 300, timeoutMs: 1000, serviceTimeMs, backlog });
      backlog = result.backlog;
      failed.push(result.failedRps);
    }
    // After the backlog has filled up (3 ticks), failures stay near λ − κ = 100.
    const settled = failed.slice(3);
    expect(Math.max(...settled) - Math.min(...settled)).toBeLessThan(0.5);
  });
});

describe("backlog [behaviour 2]", () => {
  it("steps the backlog and its wait", () => {
    expect(stepBacklog(0, 300, 200, 1)).toBe(100);
    expect(stepBacklog(50, 100, 200, 1)).toBe(0);
    expect(stepBacklog(Number.NaN, 300, 200, 2)).toBe(200);
    expect(backlogWaitMs(100, 200)).toBe(500);
    expect(backlogWaitMs(0, 0)).toBe(0);
    expect(backlogWaitMs(10, 0)).toBe(MAX_TIMEOUT_MS);
  });

  it("grows above capacity and drains to 0 below it", () => {
    let backlog = 0;
    const grown: number[] = [];
    for (let i = 0; i < 5; i++) {
      const result = tick({ arrivalRps: 300, backlog });
      expect(result.servedRps).toBeCloseTo(200, 6);
      backlog = result.backlog;
      grown.push(backlog);
    }
    for (let i = 1; i < grown.length; i++) {
      expect(grown[i]).toBeGreaterThan(grown[i - 1] ?? Infinity);
    }
    expect(backlog).toBeCloseTo(500, 3);

    const latencyWithBacklog = tick({ arrivalRps: 100, backlog }).p99LatencyMs;
    expect(latencyWithBacklog).toBeGreaterThan(tick({ arrivalRps: 100 }).p99LatencyMs);

    let ticks = 0;
    while (backlog > 0 && ticks < 100) {
      const next = tick({ arrivalRps: 100, backlog });
      expect(next.backlog).toBeLessThan(backlog);
      backlog = next.backlog;
      ticks++;
    }
    expect(backlog).toBe(0);
    expect(ticks).toBe(5);
  });

  it.each([0.5, 1, 2])(
    "conserves requests: λ·t + old backlog = (served + failed)·t + new backlog (t = %f s)",
    (tickSeconds) => {
      const inputs: Partial<QueueTickInput>[] = [
        { arrivalRps: 150, backlog: 0 }, // normal
        { arrivalRps: 150, backlog: 50, timeoutMs: 200 }, // normal, random timeouts
        { arrivalRps: 300, backlog: 400 }, // overload, backlog grows
        { arrivalRps: 500, backlog: 0, timeoutMs: 1000 }, // overload, overflow
        { arrivalRps: 100, backlog: 5000, timeoutMs: 1000 }, // backlog beyond the horizon
        { arrivalRps: 100, backlog: 30, servers: 0 }, // zero capacity
      ];
      for (const input of inputs) {
        const result = tick({ ...input, tickSeconds });
        const inflow = (input.arrivalRps ?? 0) * tickSeconds + (input.backlog ?? 0);
        const outflow = (result.servedRps + result.failedRps) * tickSeconds + result.backlog;
        expect(relativeChange(outflow, inflow)).toBeLessThan(1e-9);
        expect(result.servedRps).toBeLessThanOrEqual(result.capacityRps);
      }
    },
  );
});

describe("timeouts", () => {
  const timeoutMs = 1000;

  it("are 0 at low load and rise as load rises", () => {
    const rhos = [0.1, 0.5, 0.8, 0.9, 0.95, 0.98];
    const fractions = rhos.map((rho) => tick({ arrivalRps: rho * 200, timeoutMs }).timeoutFraction);
    expect(fractions[0]).toBeLessThan(1e-9);
    for (let i = 1; i < fractions.length; i++) {
      expect(fractions[i]).toBeGreaterThan(fractions[i - 1] ?? Infinity);
    }
  });

  it("leave p99 of successful requests below the timeout even when many time out", () => {
    // Every served request finished within T, so their p99 must be below T,
    // not pinned at it. (Default queue: 10 servers at 50 ms, κ = 200.)
    for (const arrivalRps of [190, 250, 300]) {
      const result = tick({ arrivalRps, timeoutMs: 200 });
      expect(result.timeoutFraction).toBeGreaterThan(0.01);
      expect(result.p99LatencyMs).toBeLessThan(200);
      expect(result.p50LatencyMs).toBeLessThanOrEqual(result.p99LatencyMs);
    }
  });

  it("match the steady-state tail C · e^(−(cμ − λ)(T − S))", () => {
    const queue = mmcQueue(1, 100, 9);
    const expected = queue.waitProbability * Math.exp(-queue.tailDecayPerSecond * 0.9);
    expect(timeoutFraction(queue, 1000)).toBeCloseTo(expected, 10);
    // A timeout shorter than the service time: everything times out.
    expect(timeoutFraction(queue, 50)).toBe(1);
  });

  it("in a sustained overload, serve capacity and fail the rest", () => {
    let result = tick({ arrivalRps: 300, timeoutMs });
    for (let i = 0; i < 20; i++) {
      result = tick({ arrivalRps: 300, timeoutMs, backlog: result.backlog });
    }
    expect(result.servedRps).toBeCloseTo(200, 3);
    expect(result.failedRps).toBeCloseTo(100, 1);
    expect(result.p99LatencyMs).toBeLessThanOrEqual(timeoutMs);
  });

  it("expire the backlog beyond the horizon and keep serving", () => {
    // Capacity 200 rps and H = 200 · 0.95 s = 190, so 210 of the 400 have expired.
    const result = tick({ arrivalRps: 100, backlog: 400, timeoutMs });
    expect(result.servedRps).toBeCloseTo(200, 6);
    expect(result.failedRps).toBeGreaterThanOrEqual(210);
    expect(result.backlog).toBeLessThan(190);
    expect(result.p99LatencyMs).toBeLessThanOrEqual(timeoutMs);
    expectAllFinite(result);
  });

  it.each([100, 200, 1000])(
    "never lose goodput as load rises, for λ in [0.5κ, 1.5κ] (T = %i ms)",
    (timeout) => {
      let previous = 0;
      for (let arrivalRps = 100; arrivalRps <= 300; arrivalRps += 1) {
        const served = tick({ arrivalRps, timeoutMs: timeout }).servedRps;
        expect(served).toBeGreaterThanOrEqual(previous - 1e-9);
        previous = served;
      }
    },
  );

  it("evaluate the random tail at the carried load, so goodput stays high", () => {
    // Timed-out requests leave without using a server, so the servers stay busy.
    expect(tick({ arrivalRps: 300, timeoutMs: 200 }).servedRps).toBeGreaterThan(0.9 * 200);
  });

  it("treat a negative timeout like no timeout", () => {
    const negative = tick({ arrivalRps: 150, timeoutMs: -5 });
    expect(negative).toStrictEqual(tick({ arrivalRps: 150, timeoutMs: Number.NaN }));
    expect(negative).toStrictEqual(tick({ arrivalRps: 150, timeoutMs: MAX_TIMEOUT_MS }));
  });
});

describe("work wasted on abandoned requests", () => {
  // κ = 200 rps and H = 190 requests. The tests start with a full queue
  // (backlog = H), so what must leave the queue is what is admitted, and
  // nothing has expired.
  const full: Partial<QueueTickInput> = { timeoutMs: 1000, backlog: 190 };
  const LOADS = [0, 100, 190, 200, 210, 250, 300, 399, 400, 401, 1000, 1e6];

  it("changes nothing when the share is 0 or invalid", () => {
    for (const arrivalRps of LOADS) {
      const free = tick({ ...full, arrivalRps });
      expect(free.wastedShare).toBe(0);
      for (const abandonedWorkShare of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(tick({ ...full, arrivalRps, abandonedWorkShare })).toStrictEqual(free);
      }
    }
  });

  it("changes nothing while no request overflows", () => {
    for (const arrivalRps of [0, 100, 150, 190]) {
      expect(tick({ ...full, arrivalRps, abandonedWorkShare: 0.5 })).toStrictEqual(tick({ ...full, arrivalRps }));
    }
    // Overloaded, but the queue still has room for the excess.
    const filling = { arrivalRps: 300, timeoutMs: 1000, backlog: 0 };
    expect(tick({ ...filling, abandonedWorkShare: 0.5 })).toStrictEqual(tick(filling));
  });

  it("solves served + failed = E and served + w · failed = κ", () => {
    // 1,000 servers, where hardly any request times out at random: κ = 20,000,
    // H = 19,000 and E = 30,000. By hand, served = (20,000 − 0.5 · 30,000) / 0.5
    // = 10,000 and failed = 20,000, which wastes 0.5 · 20,000 = half of κ.
    const result = tick({ servers: 1000, timeoutMs: 1000, backlog: 19_000, arrivalRps: 30_000, abandonedWorkShare: 0.5 });
    expect(result.servedRps).toBeCloseTo(10_000, 3);
    expect(result.failedRps).toBeCloseTo(20_000, 3);
    expect(result.wastedShare).toBeCloseTo(0.5, 6);
    expect(result.backlog).toBeCloseTo(19_000, 6);
  });

  it.each([0.1, 0.5, 0.9])("has no jump where the overflow starts, E = κ (w = %f)", (abandonedWorkShare) => {
    let below = 190;
    let above = 210;
    // Close in on the load at which work starts to be wasted.
    for (let i = 0; i < 60; i++) {
      const mid = (below + above) / 2;
      if (tick({ ...full, arrivalRps: mid, abandonedWorkShare }).wastedShare > 0) above = mid;
      else below = mid;
    }
    const before = tick({ ...full, arrivalRps: below - 1e-6, abandonedWorkShare });
    const after = tick({ ...full, arrivalRps: above + 1e-6, abandonedWorkShare });
    expect(before.wastedShare).toBe(0);
    expect(after.wastedShare).toBeGreaterThan(0);
    for (const key of ["servedRps", "failedRps", "backlog", "wastedShare", "p99LatencyMs"] as const) {
      expect(Math.abs(after[key] - before[key]), key).toBeLessThan(1e-4);
    }
  });

  it("makes goodput fall as load rises, down to 0", () => {
    let previous = Infinity;
    for (let arrivalRps = 210; arrivalRps <= 390; arrivalRps += 10) {
      const served = tick({ ...full, arrivalRps, abandonedWorkShare: 0.5 }).servedRps;
      expect(served).toBeLessThan(previous);
      expect(served).toBeGreaterThan(0);
      previous = served;
    }
    // w · E ≥ κ: all the capacity goes to requests that have timed out.
    const swamped = tick({ ...full, arrivalRps: 450, abandonedWorkShare: 0.5 });
    expect(swamped.servedRps).toBe(0);
    expect(swamped.wastedShare).toBe(1);
    expect(swamped.backlog).toBeCloseTo(190, 9);
  });

  it.each([0.5, 1, 2])("conserves requests and stays within bounds (t = %f s)", (tickSeconds) => {
    for (const abandonedWorkShare of [0.1, 0.5, 0.9]) {
      for (const backlog of [0, 100, 190, 5000]) {
        for (const arrivalRps of LOADS) {
          const result = tick({ timeoutMs: 1000, backlog, arrivalRps, abandonedWorkShare, tickSeconds });
          expectAllFinite(result);
          for (const value of Object.values(result)) expect(value).toBeGreaterThanOrEqual(0);
          expect(result.servedRps).toBeLessThanOrEqual(result.capacityRps);
          expect(result.wastedShare).toBeLessThanOrEqual(1);
          const inflow = arrivalRps * tickSeconds + backlog;
          const outflow = (result.servedRps + result.failedRps) * tickSeconds + result.backlog;
          expect(relativeChange(outflow, inflow)).toBeLessThan(1e-9);
        }
      }
    }
  });

  it("lowers a share above the maximum to it", () => {
    const input = { ...full, arrivalRps: 205 };
    expect(tick({ ...input, abandonedWorkShare: 1 })).toStrictEqual(
      tick({ ...input, abandonedWorkShare: MAX_ABANDONED_WORK_SHARE }),
    );
  });

  it("wastes nothing with zero capacity: there are no servers to waste", () => {
    expect(tick({ ...full, servers: 0, arrivalRps: 300, abandonedWorkShare: 0.5 }).wastedShare).toBe(0);
  });
});

describe("edge cases", () => {
  it("fails fast when capacity is zero", () => {
    for (const down of [{ servers: 0 }, { serviceTimeMs: 0 }]) {
      const result = tick({ ...down, arrivalRps: 100, backlog: 30, timeoutMs: 2000 });
      expect(result.servedRps).toBe(0);
      expect(result.failedRps).toBe(130);
      expect(result.backlog).toBe(0);
      expect(result.timeoutFraction).toBe(1);
      expect(result.utilisation).toBe(0);
      // Latency describes served requests, and none are served.
      expect(result.p50LatencyMs).toBe(0);
      expect(result.p99LatencyMs).toBe(0);
    }
  });

  it("reports utilisation above 1 when overloaded", () => {
    expect(tick({ arrivalRps: 400 }).utilisation).toBeCloseTo(2, 10);
  });

  it("never returns NaN or Infinity", () => {
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5, 0];
    for (const value of bad) {
      for (const key of [
        "servers",
        "serviceTimeMs",
        "arrivalRps",
        "backlog",
        "tickSeconds",
        "timeoutMs",
        "abandonedWorkShare",
      ] as const) {
        expectAllFinite(tick({ arrivalRps: 150, backlog: 10, [key]: value }));
      }
    }
  });
});

describe("determinism", () => {
  it("gives deep-equal results for the same inputs", () => {
    const input: QueueTickInput = {
      servers: 7,
      serviceTimeMs: 35,
      arrivalRps: 230,
      backlog: 12,
      tickSeconds: 1,
      timeoutMs: 800,
    };
    expect(queueTick(input)).toStrictEqual(queueTick({ ...input }));
  });
});
