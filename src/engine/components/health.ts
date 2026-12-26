// How a node's health changes its behaviour. Every component uses this one
// helper, so "down" and "degraded" mean the same thing everywhere.
//
// - up:       normal.
// - degraded: every request takes 1/factor times as long, so capacity drops
//             to factor × normal. factor 0.5 means half speed.
// - down:     zero capacity. Requests fail fast (queueTick does this when
//             there are no servers).

import type { ComponentHealth } from "./types.ts";

export interface HealthEffect {
  /** False when the node has no capacity at all. */
  readonly available: boolean;
  /** Multiply service times (and fixed latencies) by this. 1 when up. */
  readonly slowdown: number;
}

/**
 * Translates a health status into its effect. A degraded factor above 1 is
 * treated as 1 (degraded never means faster). A factor of 0 or an invalid
 * one means no speed at all, which is the same as down.
 */
export function healthEffect(health: ComponentHealth): HealthEffect {
  if (health.status === "down") return { available: false, slowdown: 1 };
  if (health.status === "up") return { available: true, slowdown: 1 };

  const factor = Math.min(1, health.factor);
  if (!(factor > 0)) return { available: false, slowdown: 1 };
  return { available: true, slowdown: 1 / factor };
}
