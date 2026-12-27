// Text shown on the architecture diagram: display names and number formats.

import type { SimState } from "../../engine";

export type NodeHealth = SimState["nodes"][number]["health"];

const TYPE_NAMES: Readonly<Record<string, string>> = {
  loadBalancer: "Load balancer",
  appServer: "App servers",
  cache: "Cache",
  database: "Database",
};

/** Ids longer than this are cut short on the node; the full id is in its tooltip. */
export const MAX_SHOWN_ID_LENGTH = 16;

/** A readable name for a component type, or the raw type if it has none yet. */
export function typeLabel(type: string): string {
  return Object.hasOwn(TYPE_NAMES, type) ? (TYPE_NAMES[type] ?? type) : type;
}

/** "a-very-long-node-id-here" → "a-very-long-nod…", so it fits in the box. */
export function shortId(id: string): string {
  return id.length > MAX_SHOWN_ID_LENGTH ? `${id.slice(0, MAX_SHOWN_ID_LENGTH - 1)}…` : id;
}

/**
 * True when the node can serve nothing: it is down, or degraded to a factor
 * of 0 (which the engine treats as down). The engine then reports
 * utilisation 0, which would wrongly read as idle.
 */
export function hasNoCapacity(health: NodeHealth): boolean {
  return health.status === "down" || (health.status === "degraded" && !(health.factor > 0));
}

/** "up", "down", or "degraded (50% speed)". A tiny factor still shows as "1% speed". */
export function healthLabel(health: NodeHealth): string {
  if (health.status === "degraded") {
    if (!(health.factor > 0)) return "down";
    return `degraded (${formatPercent(Math.min(1, Math.max(0.01, health.factor)))} speed)`;
  }
  return health.status;
}

/** 0.853 → "85%", 1.3 → "130%". Not capped: above 100% means overloaded. */
export function formatPercent(share: number): string {
  return `${Math.round(share * 100).toLocaleString("en-US")}%`;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });

/**
 * A rate as a bare number, so it fits in a box or between two boxes:
 * 1234.5 → "1,235", 0.42 → "0.4", 0.01 → "<0.1", 25400 → "25.4K".
 * Negative values (only rounding can make them) show as 0; non-finite as "–".
 */
export function formatRate(rps: number): string {
  if (!Number.isFinite(rps)) return "–";
  const rate = Math.max(0, rps);
  if (rate > 0 && rate < 0.05) return "<0.1";
  if (rate >= 10_000) return compact.format(rate);
  const digits = rate < 10 ? 1 : 0;
  return rate.toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** "1,235 rps", "<0.1 rps", "25.4K rps", or "–" when there is no number to show. */
export function formatRps(rps: number): string {
  const rate = formatRate(rps);
  return rate === "–" ? rate : `${rate} rps`;
}

/** "565 retries" for the retry part of an edge's traffic. */
export function formatRetries(rps: number): string {
  return `${formatRate(rps)} retries`;
}

/** Utilisation above 1 means more arrives than the node can serve, so a backlog builds. */
export function isOverloaded(utilisation: number): boolean {
  return utilisation > 1;
}
