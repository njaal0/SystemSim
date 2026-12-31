// The capacity line on each diagram node: the main setting that limits what
// the node can do, e.g. "4 servers", or for a cache how much it is actually
// answering, e.g. "answers 73%, warm".
//
// The UI may know component types (only the engine core must stay generic),
// but the engine exports node configs and states as `unknown`. So every
// field is read defensively: a missing or malformed value shows nothing (or
// a fallback), and nothing here throws.

import type { NodeMetrics, SimState } from "../../engine";
import { formatPercent, hasNoCapacity } from "./labels.ts";

/** The parts of a node the capacity line needs. */
export type CapacityNode = Pick<SimState["nodes"][number], "type" | "config" | "state"> & {
  /** The node's health from the state; used before the first tick. */
  readonly health?: SimState["nodes"][number]["health"] | undefined;
};

/** The parts of a node's tick metrics the capacity line needs. Undefined before the first tick. */
export type CapacityMetrics = Partial<Pick<NodeMetrics, "servedRps" | "forwardedRps" | "health" | "wastedShare">> | undefined;

/** The capacity line in two forms: short for the node box, a phrase for screen readers. */
interface CapacityText {
  /** E.g. "answers 73%, warm". At most 21 characters (NODE_TEXT_MAX_CHARS in layout.ts), so it fits in the box,
   *  for up to 64 cores, the most any choice gives. */
  readonly label: string;
  /** E.g. "answers 73% of requests and is warm". */
  readonly description: string;
}

/**
 * Both forms of a node's capacity line, or undefined when there is nothing
 * to show: a load balancer that turns nothing away, an unknown type, or a
 * config that is not as expected.
 *
 * - App server: "4 servers" (or "1 server").
 * - Database and read replica: "2 cores" (or "1 core"). While it spends
 *   time on requests that had already timed out, how much of it: "4 cores,
 *   85% wasted" ("4 cores, 85% of its time spent on requests that had
 *   already timed out").
 * - Load balancer: only while it sheds load, e.g. "sheds 60% of reads"
 *   ("turns away 60% of reads at once; every write goes through").
 * - Cache: the share of requests it answered itself last tick and its
 *   warmth, e.g. "answers 73%, warm" or "answers 31%, 35% warm". See
 *   `cacheAnsweredShare` for the measure; the Cold cache intro uses the same
 *   one. A down cache answers nothing: "answers 0%, cold". Before the first
 *   tick, or when nothing reached the cache, there is no measure yet, so it
 *   shows a dash: "answers –, warm" ("has answered nothing yet and is warm").
 *   It never shows the configured hit rate, which is a best case the cache
 *   does not reach once writes invalidate entries.
 */
export function capacityText(node: CapacityNode, metrics?: CapacityMetrics): CapacityText | undefined {
  switch (node.type) {
    case "appServer": {
      const servers = countField(node.config, "servers");
      return servers === undefined ? undefined : same(plural(servers, "server"));
    }
    case "database":
    case "readReplica": {
      const cores = countField(node.config, "cores");
      return cores === undefined ? undefined : coresText(plural(cores, "core"), metrics);
    }
    case "cache":
      return cacheText(node, metrics);
    case "loadBalancer":
      return sheddingText(node);
    default:
      return undefined;
  }
}

/** A database's cores, and the share of its capacity wasted last tick if there was any (NodeMetrics.wastedShare). */
function coresText(cores: string, metrics: CapacityMetrics): CapacityText {
  const wasted = shareField(metrics, "wastedShare");
  if (wasted === undefined || !(wasted > 0)) return same(cores);
  const shown = formatShare(wasted);
  return {
    label: `${cores}, ${shown} wasted`,
    description: `${cores}, ${shown} of its time spent on requests that had already timed out`,
  };
}

/**
 * The share of the requests reaching the cache that it answered itself last
 * tick, from 0 to 1: (served − forwarded) / served. By the engine's
 * convention (src/engine/components/cache.ts) a cache's own completions are
 * served − forwarded, its read hits; misses and every write are forwarded.
 *
 * This is a share of ALL requests, writes included, not a per-read hit
 * rate. It is lower than the configured hit rate because the engine's hit
 * rate is hitRate × warmth × (1 − writeShare), and it is 0 while the cache is
 * down (everything is bypassed to the database).
 *
 * Undefined when there is nothing to measure: no metrics yet, nothing
 * served, or a malformed number. Odd but finite values (forwarded above
 * served, or negative) are clamped into [0, 1].
 */
export function cacheAnsweredShare(metrics: CapacityMetrics): number | undefined {
  if (metrics === undefined || metrics === null || typeof metrics !== "object") return undefined;
  const { servedRps: served, forwardedRps: forwarded } = metrics;
  if (typeof served !== "number" || !Number.isFinite(served) || served <= 0) return undefined;
  if (typeof forwarded !== "number" || !Number.isFinite(forwarded)) return undefined;
  return Math.min(1, Math.max(0, (served - forwarded) / served));
}

/** 0 → "cold", 1 → "warm", otherwise "35% warm", never rounded to 0% or 100%. */
export function warmthLabel(warmth: number): string {
  if (!(warmth > 0)) return "cold";
  if (warmth >= 1) return "warm";
  return `${formatShare(warmth)} warm`;
}

/**
 * A share from 0 to 1 as a whole percentage, where only exactly 0 shows as
 * "0%" and only 1 as "100%": 0.001 → "1%", 0.999 → "99%".
 */
export function formatShare(share: number): string {
  if (!(share > 0)) return "0%";
  if (share >= 1) return "100%";
  return formatPercent(Math.min(0.99, Math.max(0.01, share)));
}

function cacheText(node: CapacityNode, metrics: CapacityMetrics): CapacityText | undefined {
  const hitRate = shareField(node.config, "hitRate");
  if (hitRate === undefined) return undefined;
  const warmth = shareField(node.state, "warmth");
  const withWarmth = (label: string, description: string): CapacityText =>
    warmth === undefined
      ? { label, description }
      : { label: `${label}, ${warmthLabel(warmth)}`, description: `${description} and is ${warmthLabel(warmth)}` };

  // A down cache is bypassed and answers nothing, with or without metrics.
  const health: unknown = metrics?.health ?? node.health;
  const answered = isHealth(health) && hasNoCapacity(health) ? 0 : cacheAnsweredShare(metrics);
  if (answered === undefined) {
    return withWarmth("answers –", "has answered nothing yet");
  }
  const shown = formatShare(answered);
  return withWarmth(`answers ${shown}`, `answers ${shown} of requests`);
}

/**
 * A load balancer's share of reads turned away (components/loadBalancer.ts),
 * or nothing while it turns none away. The longest label, "sheds 100% of
 * reads", fits in the box.
 */
function sheddingText(node: CapacityNode): CapacityText | undefined {
  const shed = shareField(node.config, "shedReadShare");
  if (shed === undefined || !(shed > 0)) return undefined;
  const shown = formatShare(shed);
  return {
    label: `sheds ${shown} of reads`,
    description: `turns away ${shown} of reads at once; every write goes through`,
  };
}

function isHealth(value: unknown): value is NonNullable<CapacityNode["health"]> {
  return typeof value === "object" && value !== null && typeof (value as { status?: unknown }).status === "string";
}

function same(text: string): CapacityText {
  return { label: text, description: text };
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

/** The field's value if `value` is an object and the field is a number. */
function numberField(value: unknown, key: string): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const field: unknown = (value as Record<string, unknown>)[key];
  return typeof field === "number" && Number.isFinite(field) ? field : undefined;
}

/** A whole number of at least 1, like a server or core count. */
function countField(value: unknown, key: string): number | undefined {
  const count = numberField(value, key);
  return count !== undefined && Number.isInteger(count) && count >= 1 ? count : undefined;
}

/** A share from 0 to 1, like a hit rate or warmth. */
function shareField(value: unknown, key: string): number | undefined {
  const share = numberField(value, key);
  return share !== undefined && share >= 0 && share <= 1 ? share : undefined;
}
