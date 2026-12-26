import { describe, expect, it } from "vitest";

import { failedShare, retriesDue, scheduleRetries } from "./retries.ts";
import type { EdgeState } from "./state.ts";

function edge(retries: number, retriesInFlight: EdgeState["retriesInFlight"]): EdgeState {
  return { from: "a", to: "b", retries, retriesInFlight };
}

describe("failedShare", () => {
  it("is failed / arrivals per class", () => {
    expect(failedShare({ read: 100, write: 10 }, { read: 25, write: 5 })).toEqual({ read: 0.25, write: 0.5 });
  });

  it("is 0 when nothing arrived", () => {
    expect(failedShare({ read: 0, write: 0 }, { read: 0, write: 0 })).toEqual({ read: 0, write: 0 });
    // Old backlog failing with no new arrivals: nothing to retry, all user-facing.
    expect(failedShare({ read: 0, write: 0 }, { read: 7, write: 0 })).toEqual({ read: 0, write: 0 });
  });

  it("is not capped at 1 when more fails than arrived (queued requests failing too)", () => {
    expect(failedShare({ read: 10, write: 10 }, { read: 30, write: 10 })).toEqual({ read: 3, write: 1 });
  });

  it("falls back to 0 instead of Infinity when arrivals are vanishingly small", () => {
    // 2000 / 1e-310 overflows to Infinity; Infinity × 0 would later give NaN.
    expect(failedShare({ read: 1e-310, write: 0 }, { read: 2000, write: 0 })).toEqual({ read: 0, write: 0 });
  });
});

describe("retriesDue", () => {
  it("adds up every attempt in flight", () => {
    const e = edge(2, [
      { read: 10, write: 2 },
      { read: 5, write: 1 },
    ]);
    expect(retriesDue(e)).toEqual({ read: 15, write: 3 });
  });

  it("is zero for an edge without retries", () => {
    expect(retriesDue(edge(0, []))).toEqual({ read: 0, write: 0 });
  });
});

describe("scheduleRetries", () => {
  const share = { read: 0.5, write: 0.25 };

  it("schedules nothing on an edge without retries", () => {
    expect(scheduleRetries(edge(0, []), { read: 100, write: 100 }, share)).toEqual([]);
  });

  it("sends the failures of attempt i as attempt i + 1, and drops the failures of the last attempt", () => {
    const e = edge(2, [
      { read: 40, write: 8 }, // attempt 1
      { read: 20, write: 4 }, // attempt 2: the last one allowed
    ]);
    expect(scheduleRetries(e, { read: 100, write: 40 }, share)).toEqual([
      { read: 50, write: 10 }, // attempt 1 next tick: failures of attempt 0
      { read: 20, write: 2 }, // attempt 2 next tick: failures of attempt 1
    ]);
  });

  it("always returns `retries` entries, even if the state in flight is short", () => {
    expect(scheduleRetries(edge(3, []), { read: 10, write: 0 }, { read: 1, write: 1 })).toEqual([
      { read: 10, write: 0 },
      { read: 0, write: 0 },
      { read: 0, write: 0 },
    ]);
  });

  it("schedules nothing when nothing failed", () => {
    const e = edge(1, [{ read: 3, write: 3 }]);
    expect(scheduleRetries(e, { read: 100, write: 100 }, { read: 0, write: 0 })).toEqual([{ read: 0, write: 0 }]);
  });
});
