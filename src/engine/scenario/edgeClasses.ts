// Which request classes an edge carries, and the graph rule that goes with it.
//
// An edge may be limited to some request classes (`classes: ["read"]`, say,
// for a read replica). A missing `classes` means the edge carries every
// class. A node splits each class equally over the outgoing edges that carry
// it (simulation/step.ts).
//
// The rule: a node with outgoing edges must have at least one for EACH
// class. Otherwise the node would have traffic of that class to forward and
// nowhere to send it. A node with no outgoing edges at all is fine: that is
// where requests end.
//
// A node may not be put on an edge that carries only some classes
// (insertNode): the new node would get an edge out for those classes only,
// and none for the rest. `insertOnLimitedEdgeError` gives the message.
//
// This file lives in the scenario module so both the scenario schema (at
// load) and the simulation core (operations and revived states) can use it,
// like limits.ts.

import type { RequestClass } from "./operation.ts";

/** Every request class, in a fixed order. */
export const REQUEST_CLASSES: readonly RequestClass[] = ["read", "write"];

/** The part of an edge that says what it carries. */
export interface ClassEdge {
  readonly from: string;
  readonly to: string;
  readonly classes?: readonly RequestClass[] | undefined;
}

/** Whether the edge carries class `c`. A missing `classes` carries every class. */
export function carries(edge: ClassEdge, c: RequestClass): boolean {
  return edge.classes === undefined || edge.classes.includes(c);
}

/**
 * Whether the edge carries every class: a missing `classes`, or a list that
 * names them all (`["read", "write"]` means the same as no list).
 */
export function carriesEveryClass(edge: ClassEdge): boolean {
  return REQUEST_CLASSES.every((c) => carries(edge, c));
}

/** A node with outgoing edges but none that carries `missing`. */
export interface ClassGap {
  readonly node: string;
  readonly missing: RequestClass;
}

/**
 * The first node, in edge-list order, that has outgoing edges but none for
 * some class, or undefined if every such node routes every class.
 */
export function findClassGap(edges: readonly ClassEdge[]): ClassGap | undefined {
  const senders = [...new Set(edges.map((edge) => edge.from))];
  for (const node of senders) {
    for (const c of REQUEST_CLASSES) {
      if (!edges.some((edge) => edge.from === node && carries(edge, c))) return { node, missing: c };
    }
  }
  return undefined;
}

/** The message for a class gap, e.g. `node "app" has outgoing edges, but none that carries write requests`. */
export function classGapMessage(gap: ClassGap): string {
  return `node "${gap.node}" has outgoing edges, but none that carries ${gap.missing} requests`;
}

/**
 * Why no node may be put on this edge, or undefined if one may: an edge that
 * carries only some classes would leave the new node without an edge for the
 * others. E.g. `cannot put a node on edge app -> replica: it carries only
 * read requests, so the new node would have no edge for write requests`.
 */
export function insertOnLimitedEdgeError(edge: ClassEdge): string | undefined {
  if (edge.classes === undefined || carriesEveryClass(edge)) return undefined;
  const missing = REQUEST_CLASSES.filter((c) => !carries(edge, c));
  return (
    `cannot put a node on edge ${edge.from} -> ${edge.to}: it carries only ${edge.classes.join(" and ")} requests, ` +
    `so the new node would have no edge for ${missing.join(" or ")} requests`
  );
}
