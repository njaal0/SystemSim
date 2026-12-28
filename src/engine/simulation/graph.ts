// The order in which nodes are evaluated within a tick (ADR 0002 item 2).
//
// Traffic flows along the edges, so a node can only run once every node that
// sends it traffic has run: a topological order. A graph usually has several
// valid orders, so ties are broken by the order in which the nodes are
// declared in the scenario. That makes the order, and so every result,
// deterministic.

import { classGapMessage, findClassGap, type ClassEdge } from "../scenario/edgeClasses.ts";

/** The end points of an edge; the only part of an edge the order needs. */
export interface EdgeEnds {
  readonly from: string;
  readonly to: string;
}

/**
 * Kahn's algorithm: repeatedly take a node that no remaining edge points
 * into, and remove its outgoing edges. When several nodes are ready, the one
 * declared first wins.
 *
 * Finding the ready node scans the list each time, which is quadratic. That
 * is fine: graphs have a handful of nodes, so recomputing the order at the
 * start of every tick (see `tickGraph`) costs next to nothing.
 *
 * Throws if the edges form a cycle. A loaded scenario never has one
 * (scenario/schema.ts checks this), so a cycle here is a bug.
 */
export function topologicalOrder(nodeIds: readonly string[], edges: readonly EdgeEnds[]): string[] {
  // How many not-yet-ordered nodes still send traffic to each node.
  const incoming = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  for (const { to } of edges) {
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
  }

  const order: string[] = [];
  const placed = new Set<string>();
  while (order.length < nodeIds.length) {
    const next = nodeIds.find((id) => !placed.has(id) && incoming.get(id) === 0);
    if (next === undefined) {
      throw new Error("topologicalOrder: the edges form a cycle");
    }
    order.push(next);
    placed.add(next);
    for (const { from, to } of edges) {
      if (from === next) incoming.set(to, (incoming.get(to) ?? 0) - 1);
    }
  }
  return order;
}

/**
 * What `step` needs to know about the graph in one tick, worked out once at
 * the start of the tick from the nodes and edges alone. Nothing here is
 * stored in the simulation state, so it can never go stale when the graph
 * changes.
 */
interface TickGraph<E extends EdgeEnds> {
  /** Node ids in evaluation order. */
  readonly order: readonly string[];
  /** Node id → its index in the node list. */
  readonly indexById: ReadonlyMap<string, number>;
  /** Node id → the edges leaving it, in edge-list order. */
  readonly outEdges: ReadonlyMap<string, readonly EdgeRef<E>[]>;
  /** Node id → the edges entering it, in edge-list order. */
  readonly inEdges: ReadonlyMap<string, readonly EdgeRef<E>[]>;
}

/** An edge and its index in the edge list. */
interface EdgeRef<E extends EdgeEnds> {
  readonly index: number;
  readonly edge: E;
}

/**
 * Checks the graph and builds the lookups for one tick.
 *
 * Throws "corrupt simulation state: …" if two nodes share an id, an edge
 * names a node that does not exist, the edges form a cycle, or a node with
 * outgoing edges has none for some request class (scenario/edgeClasses.ts).
 * A state made by createSimulation and step never has these problems, so
 * they can only come from a bug (or a hand-edited saved state).
 */
export function tickGraph<E extends ClassEdge>(nodeIds: readonly string[], edges: readonly E[]): TickGraph<E> {
  const indexById = new Map<string, number>();
  const outEdges = new Map<string, EdgeRef<E>[]>();
  const inEdges = new Map<string, EdgeRef<E>[]>();
  nodeIds.forEach((id, i) => {
    if (indexById.has(id)) throw corruptState(`two nodes have the id "${id}"`);
    indexById.set(id, i);
    outEdges.set(id, []);
    inEdges.set(id, []);
  });

  edges.forEach((edge, index) => {
    const out = outEdges.get(edge.from);
    const into = inEdges.get(edge.to);
    if (out === undefined || into === undefined) {
      throw corruptState(`edge ${edge.from} -> ${edge.to} names a node that does not exist`);
    }
    out.push({ index, edge });
    into.push({ index, edge });
  });

  let order: string[];
  try {
    order = topologicalOrder(nodeIds, edges);
  } catch {
    // The ends were checked above, so a cycle is the only way to get here.
    throw corruptState("the edges form a cycle");
  }
  const gap = findClassGap(edges);
  if (gap !== undefined) throw corruptState(classGapMessage(gap));
  return { order, indexById, outEdges, inEdges };
}

/** The error for a state the engine could not have made itself. */
export function corruptState(problem: string): Error {
  return new Error(`corrupt simulation state: ${problem}`);
}
