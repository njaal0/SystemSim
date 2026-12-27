// Paths through the graph and the traffic each carries (ADR 0004).
//
// A PATH is a route from the entry node to a node where requests complete,
// for one request class: "read: lb → app → cache" (a cache hit) or
// "read: lb → app → cache → db" (a miss). End-to-end latency is built per
// path (percentiles.ts), so we need to know how many of this tick's
// completed requests took each path: the path's WEIGHT, in requests per
// second.
//
// The weights come from propagating the flow through the graph in
// topological order, per class, mirroring what step.ts did with the rates:
//
// - The flow arriving at a node is split over the routes it came in on.
//   At the entry there is one route, the entry alone.
// - Each route's SHARE of the node is its part of the flow arriving there.
//   The node's served traffic is attributed to its incoming routes by these
//   shares. This is the same assumption retries.ts makes about failures:
//   a node treats every stream arriving at it alike (queueing, failing and
//   serving the same share of each).
// - Of a route's part of the served traffic, the share
//   (served − forwarded) / served completes at this node: that is the
//   route's weight as a path ending here. The rest continues, split EQUALLY
//   over the node's outgoing edges that carry class c (as in step.ts),
//   extending the route by one node. A node with no outgoing edges completes
//   what it forwards too, again as in step.ts.
//
// So route r at node X with class c gets
//
//   weight(r, c)              = share(r, c) × (served.c − forwarded.c)
//   flow(r + Y, c) on X → Y  += share(r, c) × forwarded.c / (edges out of X that carry c)
//
// Classes. Each class is traced over only the edges that carry it
// (scenario/edgeClasses.ts). A route remembers which classes it may carry:
// all of them at the start, narrowed by every edge it crosses. So a route
// over a reads-only edge to a replica is a read route only; it never gets a
// write share and never lists a write path. In a graph without `classes`
// every route carries every class, as before.
//
// Because the shares at each node sum to 1, the weights of all paths sum to
// the sum over nodes of served − forwarded: exactly TickMetrics.completedRps.
//
// Retries. A retry on edge X → Y arrives straight at Y (it does not pass
// through X again, ADR 0002 item 8). We count it as flow on the routes
// through X → Y, starting at the entry, split by X's route shares this tick
// (as if the retried requests had the same route mix as X's traffic now).
//
// Retried flow is kept apart from first attempts: a route also records the
// ATTEMPT its flow is on (0 = the first try, k = the k-th retry; the edge
// state holds retries in flight by attempt, retries.ts). A retry of attempt
// k reached Y k ticks after the first try was sent, so a path whose flow is
// on attempt k adds k × tickSeconds × 1000 ms to both its p50 and its p99.
// If a route crosses two edges with retries, the attempts (and so the
// delays) add up. Retried paths are listed separately, so the debrief can
// say "read: lb → app → db (retried)".
//
// Simplification: the delay counts whole ticks only. The time the failed
// attempt itself took before it failed (up to the timeout) is NOT added, and
// a real client may retry sooner than one tick, so a retried request's real
// latency can be higher or lower than shown (ADR 0004).
//
// Edge cases:
//
// - served = 0: nothing completes or continues; the routes still continue,
//   with flow 0, so the paths downstream exist (with weight 0). That is how
//   a down database shows up: its path is listed with weight 0.
// - Several routes into one node (a diamond): each keeps its own flow, and
//   the node's completions are split between them by their shares.
// - A node that serves something although no flow of that class arrived
//   this tick (it is draining a queue built up earlier): the served traffic
//   is split equally over ALL the routes that reach it and carry that class,
//   including routes that bring no flow of it. A node no route reaches
//   at all (cut off by a removed edge) gets a route of its own, starting at
//   that node, so every completion is still counted on some path. So does a
//   node that serves a class no route to it carries (only possible for
//   requests queued before an edge was changed).
// - A down cache is bypassed with latency 0 (components/types.ts), so the
//   paths through it simply add 0 ms for it.
//
// Latency is per class: a read path adds up the nodes' READ latencies, a
// write path their WRITE latencies (components/types.ts).
//
// Size. Every route is listed, so chained diamonds give 2^k routes from a
// graph of 2k nodes, and each crossing of an edge with R retries makes up to
// R more variants of a route (one per attempt). The graph is therefore capped
// (scenario/limits.ts): countRoutes counts the routes and variants this file
// can make (every partial route from the entry to any node, and every
// retried variant of it; a test in simulation/limits.test.ts checks the two
// agree). It ignores edge `classes`, so with them it is an upper bound. The
// scenario schema, addNode/addEdge/insertNode and `step` (before and after
// the changes) keep that count at most MAX_ROUTES (64). So one tick
// handles at most 64 routes per class and lists at most 2 × 64 = 128 paths,
// each at most MAX_NODES (32) nodes of at most MAX_ID_LENGTH (64)
// characters. Nothing here recurses; the loops are bounded by those numbers.

import type { ClassLatency, RequestClass, Rates } from "../components/types.ts";
import { carries, REQUEST_CLASSES, type ClassEdge } from "../scenario/edgeClasses.ts";

/** What the path calculation needs from one node in one tick. */
export interface PathNodeInput {
  readonly served: Rates;
  readonly forwarded: Rates;
  /** The node's own latency for successful requests, per class (components/types.ts). */
  readonly latency: ClassLatency;
}

/** Retries of one attempt that reached `to` this tick over the edge `from → to`. */
export interface RetryArrival {
  readonly from: string;
  readonly to: string;
  /** Which retry this is: 1 for the first retry, up to the edge's `retries`. */
  readonly attempt: number;
  readonly rates: Rates;
}

export interface PathInput {
  readonly entry: string;
  /** Every node id, in topological order (graph.ts). */
  readonly order: readonly string[];
  readonly nodes: ReadonlyMap<string, PathNodeInput>;
  /** Node id → its outgoing edges (where they lead, and the classes they carry), in edge-list order. */
  readonly outEdges: ReadonlyMap<string, readonly ClassEdge[]>;
  readonly retries: readonly RetryArrival[];
  /** Length of a tick in seconds: the wait before each retry. */
  readonly tickSeconds: number;
}

/** One path for one class, with the completed traffic it carried this tick. */
export interface FlowPath {
  /** Node ids from the start of the route to the node where it completes. */
  readonly nodes: readonly string[];
  readonly class: RequestClass;
  /**
   * The attempt this flow succeeded on: 0 for the first try, k ≥ 1 for the
   * k-th retry (summed if the route crosses several edges with retries).
   */
  readonly attempt: number;
  /** Completed requests per second on this path this tick. */
  readonly weightRps: number;
  /** Σ of the nodes' own p50s for this class, plus the retry delay. */
  readonly p50Ms: number;
  /** Σ of the nodes' own p99s for this class, plus the retry delay: deliberately conservative (ADR 0004). */
  readonly p99Ms: number;
}

/** Which classes a route may carry: those carried by every edge it crosses. */
type RouteClasses = Readonly<Record<RequestClass, boolean>>;

const ALL_CLASSES: RouteClasses = { read: true, write: true };

/** A route arriving at a node, the attempt its flow is on, the classes it carries and the flow it brings per class. */
interface Route {
  readonly nodes: readonly string[];
  readonly attempt: number;
  readonly classes: RouteClasses;
  flow: { read: number; write: number };
}

/** The classes a route carries after crossing `edge`. */
function narrow(classes: RouteClasses, edge: ClassEdge | undefined): RouteClasses {
  if (edge === undefined) return classes;
  return { read: classes.read && carries(edge, "read"), write: classes.write && carries(edge, "write") };
}

/** A route that starts at `id`, carries every class and has brought no flow yet. */
function startAt(id: string): Route {
  return { nodes: [id], attempt: 0, classes: ALL_CLASSES, flow: { read: 0, write: 0 } };
}

/** Routes are told apart by their nodes AND their attempt. */
function routeKey(nodes: readonly string[], attempt: number): string {
  return `${attempt}\u0000${nodes.join("\u0000")}`;
}

/**
 * Every path, with its weight and its summed latencies.
 *
 * Which paths are listed: per class, every path with a weight above 0, plus
 * every first-attempt path that ends at a node with no outgoing edges (where
 * requests end by construction), even at weight 0. Paths ending inside the
 * graph with weight 0, such as writes "ending" at a cache, and retried paths
 * with weight 0, would only be noise.
 *
 * Order (deterministic): reads first, then writes; within a class, by the
 * node where the path ends, in topological order; within a node, in the
 * order the routes reached it (edge-list order, each route's retries just
 * after it).
 */
export function tracePaths(input: PathInput): FlowPath[] {
  const { entry, order, nodes, outEdges } = input;
  const retryDelayMs = (input.tickSeconds > 0 ? input.tickSeconds : 0) * 1000;

  // Routes arriving at each node, keyed by routeKey. Filled as upstream
  // nodes run. A Map keeps insertion order, which is deterministic.
  const incoming = new Map<string, Map<string, Route>>();
  // Extends `from` over `edge` and adds `rate` of class c to the new route.
  const addFlow = (
    from: Route,
    edge: ClassEdge | undefined,
    to: string,
    attempt: number,
    c: RequestClass,
    rate: number,
  ): void => {
    let routes = incoming.get(to);
    if (routes === undefined) {
      routes = new Map();
      incoming.set(to, routes);
    }
    const nodesOnRoute = [...from.nodes, to];
    const key = routeKey(nodesOnRoute, attempt);
    let existing = routes.get(key);
    if (existing === undefined) {
      existing = { nodes: nodesOnRoute, attempt, classes: narrow(from.classes, edge), flow: { read: 0, write: 0 } };
      routes.set(key, existing);
    }
    existing.flow[c] += rate;
  };

  // The entry is reached by one route: the entry itself, on the first
  // attempt. Its flow stays 0: a lone route has share 1 whatever its flow.
  const entryRoute = startAt(entry);
  incoming.set(entry, new Map([[routeKey(entryRoute.nodes, 0), entryRoute]]));

  // Retries by sending node, so they can be added when that node runs.
  const retriesFrom = new Map<string, RetryArrival[]>();
  for (const retry of input.retries) {
    retriesFrom.set(retry.from, [...(retriesFrom.get(retry.from) ?? []), retry]);
  }

  const paths: Record<RequestClass, FlowPath[]> = { read: [], write: [] };

  for (const id of order) {
    const node = nodes.get(id);
    if (node === undefined) continue;
    const edges = outEdges.get(id) ?? [];
    const allRoutes = [...(incoming.get(id)?.values() ?? [])];
    // Cut off from every route: requests here can only be ones queued
    // earlier. Give them a route of their own (see the edge cases above).
    if (allRoutes.length === 0) allRoutes.push(startAt(id));

    for (const c of REQUEST_CLASSES) {
      // Class c goes on only over the edges that carry it, and arrived only
      // over the routes that carry it.
      const targets = edges.filter((edge) => carries(edge, c));
      let routes = allRoutes.filter((route) => route.classes[c]);
      if (routes.length === 0) {
        // No route here carries c. Usually nothing of c is here either (a
        // replica behind a reads-only edge serves no writes): no path. If
        // the node serves c anyway (requests queued before an edge was
        // changed), they get a route of their own, as a cut-off node does.
        if (!(node.served[c] > 0)) continue;
        routes = [startAt(id)];
      }

      // A path's latency for class c: the sum of its nodes' own latencies
      // for c, plus one tick for every retry.
      const latencyOf = (route: Route): { p50Ms: number; p99Ms: number } => ({
        p50Ms: sumOver(route.nodes, (n) => nodes.get(n)?.latency[c].p50Ms ?? 0) + route.attempt * retryDelayMs,
        p99Ms: sumOver(route.nodes, (n) => nodes.get(n)?.latency[c].p99Ms ?? 0) + route.attempt * retryDelayMs,
      });

      const shares = routeShares(routes, c);
      // Completes here: served − forwarded, plus what is forwarded if there
      // is nowhere to send it (as in step.ts).
      const completed = node.served[c] - node.forwarded[c] + (targets.length === 0 ? node.forwarded[c] : 0);
      const perEdge = targets.length === 0 ? 0 : node.forwarded[c] / targets.length;

      routes.forEach((route, i) => {
        const share = shares[i] ?? 0;
        const weightRps = share * completed;
        if (weightRps > 0 || (targets.length === 0 && route.attempt === 0)) {
          const latency = latencyOf(route);
          paths[c].push({
            nodes: route.nodes,
            class: c,
            attempt: route.attempt,
            weightRps,
            p50Ms: latency.p50Ms,
            p99Ms: latency.p99Ms,
          });
        }
        for (const edge of targets) addFlow(route, edge, edge.to, route.attempt, c, share * perEdge);
        // Retries sent over this node's edges: same route mix, later attempt.
        // An edge only carries retries of the classes it carries (retries.ts),
        // so a class it does not carry has rate 0 here.
        for (const retry of retriesFrom.get(id) ?? []) {
          const rate = share * retry.rates[c];
          const edge = edges.find((e) => e.to === retry.to);
          if (rate > 0) addFlow(route, edge, retry.to, route.attempt + retry.attempt, c, rate);
        }
      });
    }
  }

  return [...paths.read, ...paths.write];
}

/**
 * Each route's share of a node's traffic of class c: its part of the flow
 * arriving there. If no flow of that class arrived, an equal share each.
 * The shares always sum to 1.
 */
function routeShares(routes: readonly Route[], c: RequestClass): number[] {
  const total = sumOver(routes, (route) => route.flow[c]);
  if (total > 0 && Number.isFinite(total)) return routes.map((route) => route.flow[c] / total);
  return routes.map(() => 1 / routes.length);
}

function sumOver<T>(items: readonly T[], f: (item: T) => number): number {
  return items.reduce((acc, item) => acc + f(item), 0);
}
