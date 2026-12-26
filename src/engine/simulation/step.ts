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
//    - splits what it forwarded EQUALLY over its outgoing edges;
//    - schedules retries, for the next tick, of whatever it failed that
//      arrived over edges with retries.
//
// The core never looks inside a node's config or state, and never names a
// component type: it only uses the component contract (components/types.ts).
//
// Simplifications:
//
// - Equal split. A node with several outgoing edges sends each the same
//   share of its forwarded traffic. Real systems route by request type
//   (reads to a replica, say); that is left for later.
// - A node with no outgoing edges that still forwards something (a pass-
//   through node placed at the end of the graph) has nowhere to send it.
//   That traffic is counted as completed at the node. None of the shipped
//   leaf components forwards anything, and a test checks this.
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
import { positiveOrZero, totalRate, ZERO_RATES } from "../components/rates.ts";
import type { Rates } from "../components/types.ts";
import { applyChanges, type Action, type ChoiceLookup } from "./changes.ts";
import { tickGraph } from "./graph.ts";
import { offeredLoad } from "./load.ts";
import type { NodeMetrics, TickMetrics } from "./metrics.ts";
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
 */
export function step(state: SimState, actions: readonly Action[], choices: ChoiceLookup): StepResult {
  const changes = applyChanges(state, actions, choices);
  const changed = changes.state;

  const offered = scaleRates(
    offeredLoad(changed.load, changed.tick, changed.durationTicks),
    positiveOrZero(changed.trafficMultiplier),
  );
  const flow = runFlow(changed, offered);

  return {
    state: { ...changed, tick: changed.tick + 1, nodes: flow.nodes, edges: flow.edges },
    metrics: {
      tick: changed.tick,
      offeredRps: { total: totalRate(offered), read: offered.read, write: offered.write },
      completedRps: flow.completedRps,
      // Retries lost with a removed edge will never be answered: user-facing.
      failedRps: flow.failedRps + totalRate(changes.lostRetries),
      retryRps: flow.retryRps,
      nodes: flow.nodeMetrics,
      events: changes.events,
    },
  };
}

interface FlowResult {
  readonly nodes: NodeState[];
  readonly edges: EdgeState[];
  readonly completedRps: number;
  /** User-facing failures. */
  readonly failedRps: number;
  readonly retryRps: number;
  readonly nodeMetrics: Record<string, NodeMetrics>;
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
  for (const edge of edges) {
    const due = retriesDue(edge);
    send(edge.to, due);
    retryRps += totalRate(due);
  }

  // First attempts carried by each edge this tick (index = edge index).
  const firstAttempts: Rates[] = edges.map(() => ZERO_RATES);

  // New node and edge states. Start as copies of the old lists and replace
  // entries as nodes run; the old lists are never changed.
  const nextNodes = [...nodes];
  const nextEdges = [...edges];
  const nodeMetrics: Record<string, NodeMetrics> = {};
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

    // The node's own completions.
    completedRps += totalRate(result.served) - totalRate(result.forwarded);

    // Route what it forwarded: an equal share to each outgoing edge.
    if (outgoing.length === 0) {
      completedRps += totalRate(result.forwarded); // nowhere to go: completed here
    } else {
      const perEdge = scaleRates(result.forwarded, 1 / outgoing.length);
      for (const { index: e, edge } of outgoing) {
        firstAttempts[e] = addRates(firstAttempts[e] ?? ZERO_RATES, perEdge);
        send(edge.to, perEdge);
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
      p50Ms: result.latency.p50Ms,
      p99Ms: result.latency.p99Ms,
      health: node.health,
    };
  }

  return { nodes: nextNodes, edges: nextEdges, completedRps, failedRps, retryRps, nodeMetrics };
}
