// One tick of the simulation (ADR 0002).
//
// Each tick:
//
// 0. Changes (changes.ts): the incidents due this tick, in file order, then
//    the actions passed to `step`, in order. The flow below runs on the
//    changed system.
// 1. User traffic (the offered load × the traffic multiplier) arrives at the
//    entry node.
// 2. Retries scheduled in the previous tick arrive at their target nodes
//    (retries.ts).
// 3. Nodes run in topological order (graph.ts), derived from the nodes and
//    edges at the start of every tick, so by the time a node runs,
//    everything sent to it this tick is known. Each node:
//    - receives the sum of what its upstream nodes forwarded to it, plus its
//      retries (and, at the entry, the user traffic);
//    - advances its component by one tick, through the registry;
//    - splits what it forwarded over its outgoing edges: each class EQUALLY
//      over the edges that carry it (an edge without `classes` carries
//      every class; scenario/edgeClasses.ts);
//    - schedules retries, for the next tick, of whatever it failed that
//      arrived over edges with retries.
//
// 4. End-to-end metrics: the paths requests took and their latencies
//    (paths.ts), combined into one p50 and p99 (percentiles.ts, ADR 0004),
//    the error rate and the illustrative monthly cost. Each edge reports
//    the first attempts and the retries it carried, so a node's arrivals
//    are the sum over its incoming edges (plus the user traffic at the entry).
//
// The core never looks inside a node's config or state, and never names a
// component type: it only uses the component contract (components/types.ts).
//
// Simplifications:
//
// - Equal split per class. A node sends each edge that carries a class the
//   same share of that class. So a reads-only edge to a replica, next to an
//   edge to the database, sends half the reads to each and every write to
//   the database. Real load balancing can weigh by capacity or by load;
//   this does not.
// - A node with no outgoing edges that still forwards something (a pass-
//   through node placed at the end of the graph) has nowhere to send it.
//   That traffic is counted as completed at the node. None of the shipped
//   leaf components forwards anything, and a test checks this. A node with
//   outgoing edges always has one for each class: the scenario schema, the
//   operations and `tickGraph` all reject anything else.
//
// Accounting. With t = tickSeconds, each node keeps
//   arrivals + backlogIn/t = served + failed + backlogOut/t,
// every routed forward is some node's arrival, and every failure is either
// retried (and arrives next tick) or user-facing. Retries in flight on an
// edge that a change removes are counted as user-facing failures in that
// tick. Summed over a run:
//   offered = completed + user-facing failed + Δ total backlog + retries in flight.
//
// One known exception: removing a node (only an incident can) drops the
// requests queued inside it. The core cannot read a component's state, so it
// cannot count them, and the sum above comes up short by that node's last
// reported backlog. A test pins this gap (changes.test.ts).

import { getComponentType } from "../components/registry.ts";
import { carries, classGapMessage, findClassGap, type ClassEdge } from "../scenario/edgeClasses.ts";
import { positiveOrZero, totalRate, ZERO_RATES } from "../components/rates.ts";
import type { ClassLatency, Percentiles, Rates, RequestClass } from "../components/types.ts";
import {
  countRoutes,
  MAX_EDGES,
  MAX_ID_LENGTH,
  MAX_INCIDENTS,
  MAX_NODES,
  MAX_OPERATIONS_PER_INCIDENT,
  MAX_ROUTES,
} from "../scenario/limits.ts";
import { EdgeClassesSchema } from "../scenario/operation.ts";
import { applyChanges, type Action, type ChoiceLookup } from "./changes.ts";
import { tickGraph } from "./graph.ts";
import { offeredLoad } from "./load.ts";
import type { EdgeMetrics, NodeMetrics, PathMetrics, TickMetrics } from "./metrics.ts";
import { tracePaths, type FlowPath, type PathNodeInput, type RetryArrival } from "./paths.ts";
import { mixturePercentiles } from "./percentiles.ts";
import { addRates, scaleRates, sumRates } from "./rates.ts";
import { failedShare, retriesDue, scheduleRetries } from "./retries.ts";
import type { EdgeState, NodeState, SimState } from "./state.ts";

export interface StepResult {
  /** The state after this tick; pass it to the next `step`. */
  readonly state: SimState;
  readonly metrics: TickMetrics;
}

/**
 * Advances the simulation by one tick, applying the incidents due this tick
 * and then `actions`. Pure: `state` is never changed, and the same state,
 * actions and choices always give the same result.
 *
 * `choices` finds the choice for a "choose" action. It is passed in so the
 * core does not depend on the choices module (ADR 0003); src/engine/session.ts
 * binds the real registry.
 *
 * Bad actions (malformed, an unknown action type, an unknown or unavailable
 * choice) never throw: they are skipped and reported as "rejected" events in
 * the metrics.
 *
 * Throws "corrupt simulation state: …" for a state past the limits (see
 * `assertWithinLimits`), checked both before the changes and after them, on
 * the graph that is actually traced.
 */
export function step(state: SimState, actions: readonly Action[], choices: ChoiceLookup): StepResult {
  assertWithinLimits(state);
  const changes = applyChanges(state, actions, choices);
  const changed = changes.state;
  // addNode, addEdge and insertNode already keep the graph within the
  // limits; this makes sure, whatever the revived state held, nothing
  // oversized is traced (see assertWithinLimits for the one way it can still
  // happen).
  assertWithinLimits(changed);

  const offered = scaleRates(
    offeredLoad(changed.load, changed.tick, changed.durationTicks),
    positiveOrZero(changed.trafficMultiplier),
  );
  const flow = runFlow(changed, offered);
  // Retries lost with a removed edge will never be answered: user-facing.
  const failedRps = flow.failedRps + totalRate(changes.lostRetries);

  return {
    state: { ...changed, tick: changed.tick + 1, nodes: flow.nodes, edges: flow.edges },
    metrics: {
      tick: changed.tick,
      offeredRps: { total: totalRate(offered), read: offered.read, write: offered.write },
      completedRps: flow.completedRps,
      failedRps,
      retryRps: flow.retryRps,
      pendingRetryRps: pendingRetryRps(flow.edges),
      errorRate: errorRate(flow.completedRps, failedRps),
      latency: mixturePercentiles(
        flow.paths.map((path) => ({ weight: path.weightRps, p50Ms: path.p50Ms, p99Ms: path.p99Ms })),
      ),
      paths: flow.paths.map((path) => pathMetrics(path, flow.completedRps)),
      monthlyCostUsd: monthlyCostUsd(changed),
      nodes: flow.nodeMetrics,
      edges: flow.edgeMetrics,
      events: changes.events,
    },
  };
}

/**
 * Backstop for the limits (scenario/limits.ts). A state made by
 * createSimulation and step never breaks them: the scenario schema checks
 * them at load, and addNode, addEdge and insertNode reject an operation that
 * would break them. So only a hand-edited revived state can get here, and it
 * must give an error, not run the process out of memory tracing millions of
 * paths (paths.ts) or copying huge ids into every tick's metrics.
 *
 * Checks the number of nodes, edges, incidents and operations per incident,
 * the length of node ids and types and of edge ends, each edge's `retries`
 * (a non-negative integer: a negative one could otherwise hide routes from
 * the count) and `retriesInFlight` (an array exactly `retries` long, as
 * state.ts promises: paths.ts makes one attempt per retry in flight, so
 * more of them than `retries` would hide routes from the count), each
 * edge's `classes` (absent, or a non-empty list of distinct request classes,
 * as the edge schema allows), that every node with outgoing edges has one
 * for each class (scenario/edgeClasses.ts), and the route count. The
 * incidents' operations themselves are checked when they are applied
 * (operations.ts).
 *
 * The class rule is checked here, before the changes, so a revived state
 * with a gap is refused even if this tick's changes would close it: a
 * corrupt state is not repaired by a lucky choice.
 *
 * Why check again after the changes? addNode, addEdge and insertNode check
 * the limits on the whole graph they produce, but removeEdge and removeNode do
 * not, since removing never adds a route to an acyclic graph. A revived
 * state may have a cycle, though, and countRoutes leaves out the nodes on a
 * cycle and downstream of it. An incident that removes an edge of the cycle
 * brings those nodes back into the count, so only the second check sees
 * them (limits.test.ts has that case).
 */
function assertWithinLimits(state: SimState): void {
  if (state.nodes.length > MAX_NODES) throw corruptState("too many nodes");
  if (state.edges.length > MAX_EDGES) throw corruptState("too many edges");
  if (!isList(state.incidents)) throw corruptState("incidents is not a list");
  if (state.incidents.length > MAX_INCIDENTS) throw corruptState("too many incidents");
  state.incidents.forEach((incident, i) => {
    if (!isList(incident.operations)) throw corruptState(`incident ${i}'s operations is not a list`);
    if (incident.operations.length > MAX_OPERATIONS_PER_INCIDENT) {
      throw corruptState(`incident ${i} has too many operations`);
    }
  });
  state.nodes.forEach((node, i) => {
    if (!isId(node.id)) throw corruptState(`node ${i} has an invalid id (1 to ${MAX_ID_LENGTH} characters)`);
    if (!isId(node.type)) throw corruptState(`node ${i} has an invalid type (1 to ${MAX_ID_LENGTH} characters)`);
  });
  state.edges.forEach((edge, i) => {
    if (!isId(edge.from) || !isId(edge.to)) {
      throw corruptState(`edge ${i} has an invalid end (1 to ${MAX_ID_LENGTH} characters)`);
    }
    if (!Number.isInteger(edge.retries) || edge.retries < 0 || !isList(edge.retriesInFlight)) {
      throw corruptState(`edge ${edge.from} -> ${edge.to} has invalid retries`);
    }
    if (edge.retriesInFlight.length !== edge.retries) {
      throw corruptState(
        `edge ${edge.from} -> ${edge.to} has ${edge.retriesInFlight.length} retries in flight, ` +
          `but its retries is ${edge.retries} (the two must match)`,
      );
    }
    if (!EdgeClassesSchema.optional().safeParse(edge.classes).success) {
      throw corruptState(`edge ${edge.from} -> ${edge.to} has invalid classes`);
    }
  });
  const gap = findClassGap(state.edges);
  if (gap !== undefined) throw corruptState(classGapMessage(gap));
  const routes = countRoutes(
    state.nodes.map((node) => node.id),
    state.edges,
    state.entry,
  );
  if (!(routes <= MAX_ROUTES)) throw corruptState("too many routes");
}

/** Array.isArray without narrowing (a type guard would turn a typed array into any[]). */
function isList(value: unknown): boolean {
  return Array.isArray(value);
}

function isId(value: unknown): boolean {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_ID_LENGTH;
}

function corruptState(problem: string): Error {
  return new Error(`corrupt simulation state: ${problem}`);
}

interface FlowResult {
  readonly nodes: NodeState[];
  readonly edges: EdgeState[];
  readonly completedRps: number;
  /** User-facing failures. */
  readonly failedRps: number;
  readonly retryRps: number;
  readonly nodeMetrics: Record<string, NodeMetrics>;
  /** Per edge, in the order of the edges. */
  readonly edgeMetrics: EdgeMetrics[];
  /** Every path with its completed traffic this tick (paths.ts). */
  readonly paths: FlowPath[];
}

/** Failed requests waiting to be retried in the next tick (in flight on any edge). */
function pendingRetryRps(edges: readonly EdgeState[]): number {
  return edges.reduce((acc, edge) => acc + totalRate(sumRates(edge.retriesInFlight)), 0);
}

/**
 * failed / (completed + failed): the share of the requests that finished
 * this tick (successfully or for good) that failed. 0 when nothing finished.
 */
function errorRate(completedRps: number, failedRps: number): number {
  const finished = completedRps + failedRps;
  return finished > 0 ? failedRps / finished : 0;
}

/**
 * A path for the metrics. Its share is its weight divided by completedRps
 * as step counted it, so the shares sum to 1 exactly when the path weights
 * add up to completedRps (a test checks this).
 */
function pathMetrics(path: FlowPath, completedRps: number): PathMetrics {
  return {
    nodes: [...path.nodes],
    class: path.class,
    attempt: path.attempt,
    shareOfCompleted: completedRps > 0 ? path.weightRps / completedRps : 0,
    p50Ms: path.p50Ms,
    p99Ms: path.p99Ms,
  };
}

/**
 * A node's latency for display: its class latencies averaged, weighted by
 * what each class served this tick (an equal weight each when nothing was
 * served). For a queue below its timeout this is exactly the queue's own
 * latency at the blended service time (components/mixedQueue.ts). It is a
 * summary for the node view only; end-to-end latency uses the per-class
 * numbers (paths.ts).
 */
function displayLatency(served: Rates, latency: ClassLatency): Percentiles {
  const total = totalRate(served);
  const readWeight = total > 0 && Number.isFinite(total) ? served.read / total : 0.5;
  const blend = (p: keyof Percentiles): number => readWeight * latency.read[p] + (1 - readWeight) * latency.write[p];
  return { p50Ms: blend("p50Ms"), p99Ms: blend("p99Ms") };
}

/**
 * ILLUSTRATIVE monthly cost: the sum of each node's monthlyCostUsd(config),
 * looked up through the registry. Not real prices.
 */
function monthlyCostUsd(state: SimState): number {
  return state.nodes.reduce((acc, node) => {
    const component = getComponentType(node.type);
    if (component === undefined) throw new Error(`step: node "${node.id}" has unknown type "${node.type}"`);
    return acc + component.monthlyCostUsd(node.config);
  }, 0);
}

/**
 * What one outgoing edge gets of a node's forwarded traffic: for each class
 * the edge carries, an equal share with the other outgoing edges that carry
 * it; 0 for a class it does not carry. Every class is carried by at least one
 * outgoing edge (tickGraph checks), so the shares add up to `forwarded`.
 *
 * Written as `forwarded × (1 / n)` so a graph without `classes` gives
 * exactly the numbers of the old equal split over all edges.
 */
function edgeShare(forwarded: Rates, edge: ClassEdge, outgoing: readonly ClassEdge[]): Rates {
  const shareOf = (c: RequestClass): number => {
    if (!carries(edge, c)) return 0;
    const carriers = outgoing.filter((other) => carries(other, c)).length;
    return forwarded[c] * (1 / carriers);
  };
  return { read: shareOf("read"), write: shareOf("write") };
}

/** Runs every node once, in order, passing traffic along the edges. */
function runFlow(state: SimState, offered: Rates): FlowResult {
  const { nodes, edges } = state;

  // The order and the lookups, derived afresh each tick (and checked).
  const graph = tickGraph(
    nodes.map((node) => node.id),
    edges,
  );
  if (!graph.indexById.has(state.entry)) {
    throw new Error(`corrupt simulation state: the entry node "${state.entry}" does not exist`);
  }

  // What reaches each node this tick. Filled in as upstream nodes run.
  const arrivals = new Map<string, Rates>();
  const send = (to: string, rates: Rates): void => {
    arrivals.set(to, addRates(arrivals.get(to) ?? ZERO_RATES, rates));
  };

  send(state.entry, offered);
  let retryRps = 0;
  const retryArrivals: RetryArrival[] = [];
  // Retries arriving over each edge this tick (index = edge index), for the edge metrics.
  const retriesArrived: Rates[] = [];
  for (const edge of edges) {
    const due = retriesDue(edge);
    send(edge.to, due);
    retriesArrived.push(due);
    retryRps += totalRate(due);
    // By attempt, so the paths can add the retry delay (paths.ts).
    edge.retriesInFlight.forEach((rates, k) => {
      retryArrivals.push({ from: edge.from, to: edge.to, attempt: k + 1, rates });
    });
  }

  // First attempts carried by each edge this tick (index = edge index).
  const firstAttempts: Rates[] = edges.map(() => ZERO_RATES);

  // New node and edge states. Start as copies of the old lists and replace
  // entries as nodes run; the old lists are never changed.
  const nextNodes = [...nodes];
  const nextEdges = [...edges];
  const nodeMetrics: Record<string, NodeMetrics> = {};
  const pathNodes = new Map<string, PathNodeInput>();
  let completedRps = 0;
  let failedRps = 0;

  for (const id of graph.order) {
    const index = graph.indexById.get(id) ?? -1;
    const node = nodes[index];
    if (node === undefined) throw new Error(`step: the evaluation order names unknown node "${id}"`);
    const outgoing = graph.outEdges.get(id) ?? [];
    const incoming = graph.inEdges.get(id) ?? [];
    const component = getComponentType(node.type);
    if (component === undefined) throw new Error(`step: node "${id}" has unknown type "${node.type}"`);

    const nodeArrivals = arrivals.get(id) ?? ZERO_RATES;
    const result = component.step({
      config: node.config,
      state: node.state,
      health: node.health,
      arrivals: nodeArrivals,
      tickSeconds: state.tickSeconds,
    });
    nextNodes[index] = { ...node, state: result.state };
    pathNodes.set(id, { served: result.served, forwarded: result.forwarded, latency: result.latency });

    // The node's own completions.
    completedRps += totalRate(result.served) - totalRate(result.forwarded);

    // Route what it forwarded: each class in equal shares over the edges
    // that carry it.
    if (outgoing.length === 0) {
      completedRps += totalRate(result.forwarded); // nowhere to go: completed here
    } else {
      const edgeList = outgoing.map(({ edge }) => edge);
      for (const { index: e, edge } of outgoing) {
        const share = edgeShare(result.forwarded, edge, edgeList);
        firstAttempts[e] = addRates(firstAttempts[e] ?? ZERO_RATES, share);
        send(edge.to, share);
      }
    }

    // Retry what failed here, on every incoming edge that has retries.
    // Everything that fails and is not retried is user-facing.
    const share = failedShare(nodeArrivals, result.failed);
    let retriedRps = 0;
    for (const { index: e, edge } of incoming) {
      const retriesInFlight = scheduleRetries(edge, firstAttempts[e] ?? ZERO_RATES, share);
      nextEdges[e] = { ...edge, retriesInFlight };
      retriedRps += totalRate(sumRates(retriesInFlight));
    }
    // Never below 0; only rounding could make it so.
    failedRps += Math.max(0, totalRate(result.failed) - retriedRps);

    nodeMetrics[id] = {
      arrivalsRps: totalRate(nodeArrivals),
      servedRps: totalRate(result.served),
      failedRps: totalRate(result.failed),
      forwardedRps: totalRate(result.forwarded),
      utilisation: result.utilisation,
      backlog: result.backlog,
      ...displayLatency(result.served, result.latency),
      health: node.health,
    };
  }

  const paths = tracePaths({
    entry: state.entry,
    order: graph.order,
    nodes: pathNodes,
    outEdges: new Map(graph.order.map((id) => [id, (graph.outEdges.get(id) ?? []).map(({ edge }) => edge)])),
    retries: retryArrivals,
    tickSeconds: state.tickSeconds,
  });

  const edgeMetrics: EdgeMetrics[] = edges.map((edge, e) => ({
    from: edge.from,
    to: edge.to,
    firstAttemptRps: totalRate(firstAttempts[e] ?? ZERO_RATES),
    retryRps: totalRate(retriesArrived[e] ?? ZERO_RATES),
  }));

  return { nodes: nextNodes, edges: nextEdges, completedRps, failedRps, retryRps, nodeMetrics, edgeMetrics, paths };
}
