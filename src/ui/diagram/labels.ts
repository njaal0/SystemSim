// Text shown on the architecture diagram: display names and number formats.
// Rates use the shared formats in ../format.ts.

import type { SimState } from "../../engine";
import { formatRate } from "../format.ts";

export type NodeHealth = SimState["nodes"][number]["health"];
export type EdgeClasses = SimState["edges"][number]["classes"];

const TYPE_NAMES: Readonly<Record<string, string>> = {
  loadBalancer: "Load balancer",
  appServer: "App servers",
  cache: "Cache",
  database: "Database",
  readReplica: "Read replica",
};

/** Plural names of the request classes, for edges that carry only some of them. */
const CLASS_NAMES: Readonly<Record<string, string>> = {
  read: "reads",
  write: "writes",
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

/**
 * "reads only" for an edge that carries only reads, or undefined for an edge
 * that carries every class (no `classes`, or all of them listed). Unknown
 * class names are shown as they are.
 */
export function edgeClassesLabel(classes: EdgeClasses): string | undefined {
  if (classes === undefined || classes.length === 0) return undefined;
  if (Object.keys(CLASS_NAMES).every((name) => (classes as readonly string[]).includes(name))) return undefined;
  const names = classes.map((name) => CLASS_NAMES[name] ?? name);
  return `${names.join(" and ")} only`;
}

/** "565 retries" for the retry part of an edge's traffic. */
export function formatRetries(rps: number): string {
  return `${formatRate(rps)} retries`;
}

/** Utilisation above 1 means more arrives than the node can serve, so a backlog builds. */
export function isOverloaded(utilisation: number): boolean {
  return utilisation > 1;
}
