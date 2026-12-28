// Size limits (docs/design/engine-interfaces.md, section 1, "Limits").
//
// The engine must never crash the process it runs in (a Web Worker, later):
// `handle` turns exceptions into error events, but nothing can catch running
// out of memory. So every input that sets how much work or memory the engine
// uses is bounded, and a small file can never make it blow up:
//
// - the array lengths in the scenario and operation schemas. zod checks
//   `.max` before it parses the elements, so even a sparse array of length
//   1e7 is rejected at once with a single issue;
// - the number of routes through the graph (`countRoutes`), because the
//   path tracing in simulation/paths.ts lists every route, and chained
//   diamonds give 2^k of them from a graph of only 2k nodes;
// - the length of ids (node ids and types, edge ends, the entry, choice ids),
//   because each tick's metrics repeat node ids once per path and per node,
//   so a long id is copied hundreds of times per tick into a step's output;
// - the number of servers in one queue (MAX_SERVERS), because the Erlang C
//   recurrence in queueing.ts takes one step per server, many times per node
//   per tick;
// - the load (MAX_USERS, MAX_REQUESTS_PER_USER_PER_SECOND), so the offered
//   rate stays a finite, reasonable number instead of overflowing to
//   Infinity;
// - the length of the run (MAX_DURATION_TICKS), because the UI keeps one
//   metrics entry per tick for the graphs (ADR 0005), so the run length
//   bounds that history.
//
// The scenario schema enforces these on the scenario as written. The
// simulation core enforces them for every operation (at load, when
// createSimulation replays the incidents, and at run time) and, as a backstop
// for revived states, in every step, both before and after the tick's
// changes. This file lives in the scenario module so both can import it (the
// core may import the scenario module, not the other way round).

/** The most nodes the graph may have, in the architecture and at any later point. */
export const MAX_NODES = 32;
/** The most edges the graph may have, in the architecture and at any later point. */
export const MAX_EDGES = 256;
/** The most incidents a scenario may have. */
export const MAX_INCIDENTS = 100;
/** The most operations one incident may have. */
export const MAX_OPERATIONS_PER_INCIDENT = 32;
/** The most choice ids a scenario may offer. */
export const MAX_AVAILABLE_CHOICES = 32;
/** The most edges one addNode operation may add. */
export const MAX_ADD_NODE_EDGES = 16;
/**
 * The most routes the graph may have, as counted by `countRoutes`: every
 * partial route from the entry (to any node, not only to a leaf) and every
 * retried variant counts once. Every node counts at least one route, so this
 * must be at least MAX_NODES (a test checks it). The shipped scenarios have
 * 3 to 4 nodes and fewer than 10 routes.
 */
export const MAX_ROUTES = 64;
/** The most characters an id may have: node ids and types, edge ends, the entry and choice ids. */
export const MAX_ID_LENGTH = 64;
/**
 * The most servers one queueing component may have: app server instances,
 * database cores. Far above any shipped scenario (and the choices' own caps,
 * 32 app servers and 64 cores), and far below the point where the Erlang C
 * recurrence (one step per server) gets slow. The component config schemas
 * enforce it, so a setConfig patch is held to it too.
 */
export const MAX_SERVERS = 1024;
/**
 * The most users a load pattern may have at any point (`users`, `base`,
 * `peak`, `from`, `to`). One hundred million users is far beyond any
 * scenario here.
 */
export const MAX_USERS = 1e8;
/** The most requests one user may send per second. */
export const MAX_REQUESTS_PER_USER_PER_SECOND = 1000;
/**
 * The most ticks a run may have (`timeline.durationTicks`): one simulated
 * hour at one tick per second. The shipped scenarios use 300 and 600. The UI
 * keeps every tick's metrics (ADR 0005), so this bounds that history.
 * Incident ticks and spikes must lie within the timeline, so they are bounded
 * by it too.
 */
export const MAX_DURATION_TICKS = 3600;

/** What the route count needs from an edge. A missing `retries` means 0. */
interface RouteEdge {
  readonly from: string;
  readonly to: string;
  readonly retries?: number | undefined;
}

/**
 * The number of routes simulation/paths.ts traces through the graph each
 * tick, per request class, counting every attempt a route can carry.
 *
 * paths.ts gives every node the routes that reach it from the entry: one at
 * the entry itself, and at any other node the sum over its incoming edges
 * u → v of the routes reaching u. A node that no route reaches (no incoming
 * edges) gets a route of its own, starting there. So, in one pass over a
 * topological order:
 *
 *   routes(entry) = 1
 *   routes(v)     = Σ routes(u) over the edges u → v, or 1 if that is 0
 *
 * Retries. paths.ts also tells routes apart by the attempt their flow is
 * on: crossing an edge with R retries gives attempts +0 to +R, and the
 * attempts add up along a route. So a route whose edges have R₁, R₂, ...
 * retries comes in up to 1 + ΣRᵢ variants (attempt 0 to ΣRᵢ). The count
 * includes them:
 *
 *   retrySum(v) = Σ over routes r reaching v of the retries on r's edges
 *               = Σ (retrySum(u) + routes(u) × retries(u → v)) over the edges u → v
 *   result      = Σ over all nodes v of routes(v) + retrySum(v)
 *
 * So the result bounds the routes paths.ts handles in one tick, per class,
 * and it lists at most twice that many paths (reads and writes).
 *
 * Edge `classes` are ignored: every edge counts, whatever it carries. paths.ts
 * follows each class only over the edges that carry it, so with `classes` it
 * may build fewer routes than this; without them, exactly this many.
 *
 * So this is NOT the number of end-to-end routes: a chain of 10 nodes
 * counts 10 (one partial route to each node), not 1.
 *
 * Nodes on a cycle (and downstream of one) are left out; the callers report
 * cycles separately. Edges naming a node not in `nodeIds` are ignored.
 * Iterative and linear in the size of the graph. The numbers are floats, so
 * a huge count is a huge number (never wraps around). A negative `retries`
 * counts as 0; a NaN `retries` gives NaN and an infinite one Infinity, which
 * callers must treat as over the limit (compare with `!(count <= MAX_ROUTES)`).
 */
export function countRoutes(nodeIds: readonly string[], edges: readonly RouteEdge[], entry: string): number {
  const known = new Set(nodeIds);
  const incoming = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const outgoing = new Map<string, RouteEdge[]>();
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to)) continue;
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    const out = outgoing.get(edge.from) ?? [];
    out.push(edge);
    outgoing.set(edge.from, out);
  }

  // Routes and retry sums arriving at each node from upstream.
  const routesIn = new Map<string, number>();
  const retriesIn = new Map<string, number>();
  const ready = [...incoming.keys()].filter((id) => incoming.get(id) === 0);
  let total = 0;
  for (let id = ready.pop(); id !== undefined; id = ready.pop()) {
    const arriving = (id === entry ? 1 : 0) + (routesIn.get(id) ?? 0);
    const routes = arriving > 0 ? arriving : 1;
    const retrySum = retriesIn.get(id) ?? 0;
    total += routes + retrySum;
    for (const edge of outgoing.get(id) ?? []) {
      // Negative retries make no attempts, so they count as 0 (and can never
      // cancel out routes elsewhere); NaN stays NaN, which is over the limit.
      const retries = Math.max(0, edge.retries ?? 0);
      routesIn.set(edge.to, (routesIn.get(edge.to) ?? 0) + routes);
      retriesIn.set(edge.to, (retriesIn.get(edge.to) ?? 0) + retrySum + routes * retries);
      const remaining = (incoming.get(edge.to) ?? 0) - 1;
      incoming.set(edge.to, remaining);
      if (remaining === 0) ready.push(edge.to);
    }
  }
  return total;
}

/** The message for a graph with too many routes (as counted by `countRoutes`). */
export function tooManyRoutes(): string {
  return (
    `the graph is too branchy: more than ${MAX_ROUTES} routes through it ` +
    "(each partial route from the entry, and each retried variant, counts once)"
  );
}
