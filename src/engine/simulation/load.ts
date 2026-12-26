// Offered load: how much user traffic enters the system at a given tick.
//
// A scenario describes the number of users over time with a pattern, plus
// how many requests one user sends per second and the share of reads:
//
//   offered = users(tick) × requestsPerUserPerSecond, split by readRatio
//
// One tick is one simulated second (ADR 0002 item 11), so the result is in
// requests per second.

import { splitRate } from "../components/rates.ts";
import type { Rates } from "../components/types.ts";
import type { Load, UserPattern } from "../scenario/schema.ts";

/**
 * Number of users at `tick` for a pattern. `durationTicks` is the length of
 * the run (ticks 0 to durationTicks − 1).
 *
 * - steady:    constant.
 * - growth:    a straight line from `from` at tick 0 to `to` at the last
 *              tick. Ticks after the end of the run stay at `to`.
 * - spike:     `base`, except `peak` during [atTick, atTick + durationTicks).
 * - dailyPeak: base + (peak − base)·(1 − cos(2π·tick/periodTicks))/2, a
 *              smooth wave that starts at base and reaches peak half way
 *              through each period.
 */
export function usersAt(users: UserPattern, tick: number, durationTicks: number): number {
  switch (users.pattern) {
    case "steady":
      return users.users;

    case "growth": {
      const lastTick = durationTicks - 1;
      // A one-tick run is already at its last tick.
      const progress = lastTick > 0 ? Math.min(1, Math.max(0, tick / lastTick)) : 1;
      return users.from + (users.to - users.from) * progress;
    }

    case "spike": {
      const inSpike = tick >= users.atTick && tick < users.atTick + users.durationTicks;
      return inSpike ? users.peak : users.base;
    }

    case "dailyPeak": {
      const wave = (1 - Math.cos((2 * Math.PI * tick) / users.periodTicks)) / 2;
      return users.base + (users.peak - users.base) * wave;
    }
  }
}

/** The user traffic offered at `tick`, in requests per second per class. */
export function offeredLoad(load: Load, tick: number, durationTicks: number): Rates {
  const total = usersAt(load.users, tick, durationTicks) * load.requestsPerUserPerSecond;
  return splitRate(total, load.readRatio);
}
