// Applying operations (ADR 0003): the only way incidents and choices change
// a running system.
//
// The operations themselves are defined, as data, in scenario/operation.ts:
// setConfig, setHealth, addNode, removeNode, removeEdge, addEdge and
// insertNode. This file turns one operation into a new SimState. Like
// `step`, it is pure: the input state is never changed.
//
// Rejections. An operation that cannot be applied (not a valid operation at
// all, an unknown node, an invalid config, removing the entry node, an edge
// that would close a cycle or duplicate another, a node put on an edge that
// carries only some request classes, a graph grown past the limits in
// scenario/limits.ts, ...) leaves the state as it was and comes back as
// `{ ok: false, errors }`. One rule is checked per change instead of per
// operation: every node with outgoing edges must have one for each request
// class (scenario/edgeClasses.ts). applyOperations checks it once the whole
// list has been applied, so a change may pass through a gap on its way
// (remove an edge, then add its replacement).
//
// Every operation is first checked against OperationSchema, because
// operations reach this file from places the type checker cannot vouch for:
// a saved state's incidents, or a choice's recipe. Nothing here throws for a
// bad operation. Each error has a path relative to the operation, e.g.
// "patch.cores" or "node.config.hitRate", so the same errors serve the
// load-time check in create.ts (which prefixes "incidents[0].operations[1]")
// and the "rejected" events in step.ts.
//
// The same graph rules are checked at load, for incidents, by the replay in
// scenario/schema.ts (checkIncidents). A new operation, or a new rule, must
// be added in both places.
//
// Conservation. Retries in flight live on edges (retries.ts). When an edge
// disappears (removeEdge, or removeNode taking the node's edges with it),
// those retries have nowhere to go. They are returned as `lostRetries`, and
// step.ts counts them as user-facing failures in the tick, so no request
// silently vanishes. insertNode loses nothing: the retries move, with the
// edge's retry policy, to the new `node -> to` edge, and still reach `to`.
//
// Known gap: a removed node's own backlog (requests queued inside it) is not
// counted, because the core cannot read a component's state (only the
// component knows where its backlog is kept), so removing a node with a
// queue breaks exact conservation by that queue (see step.ts, Accounting).
// No choice removes a node; only an incident can.

import { getComponentType, parseComponentConfig } from "../components/registry.ts";
import { ZERO_RATES } from "../components/rates.ts";
import type { Rates } from "../components/types.ts";
import { formatPath, joinPath } from "../scenario/errors.ts";
import { classGapMessage, findClassGap, insertOnLimitedEdgeError } from "../scenario/edgeClasses.ts";
import { countRoutes, MAX_EDGES, MAX_NODES, MAX_ROUTES, tooManyRoutes } from "../scenario/limits.ts";
import {
  OperationSchema,
  type EdgeSpec,
  type NodeSpec,
  type Operation,
  type RequestClass,
} from "../scenario/operation.ts";
import { topologicalOrder } from "./graph.ts";
import { addRates } from "./rates.ts";
import { retriesDue } from "./retries.ts";
import type { EdgeState, NodeState, SimState } from "./state.ts";

/** Why an operation was rejected. `path` is relative to the operation; empty for the whole operation. */
export interface OperationError {
  readonly path: string;
  readonly message: string;
}

export type ApplyOperationResult =
  | {
      readonly ok: true;
      readonly state: SimState;
      /** Retries that were in flight on edges this operation removed. */
      readonly lostRetries: Rates;
    }
  | { readonly ok: false; readonly errors: readonly OperationError[] };

/** Applies one operation. Pure; never throws for a bad operation (see the top of the file). */
export function applyOperation(state: SimState, operation: Operation): ApplyOperationResult {
  const parsed = OperationSchema.safeParse(operation);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => ({ path: formatPath(issue.path), message: issue.message })) };
  }
  const valid = parsed.data;
  switch (valid.op) {
    case "setConfig":
      return setConfig(state, valid.node, valid.patch);
    case "setHealth":
      return setHealth(state, valid.node, valid.health, valid.factor);
    case "addNode":
      return addNode(state, valid.node, valid.edges);
    case "removeNode":
      return removeNode(state, valid.node);
    case "removeEdge":
      return removeEdge(state, valid.from, valid.to);
    case "addEdge":
      return addEdge(state, { from: valid.from, to: valid.to, retries: valid.retries, classes: valid.classes });
    case "insertNode":
      return insertNode(state, valid.node, valid.from, valid.to);
  }
}

/**
 * Applies a list of operations in order, all or nothing: if any one is
 * rejected, the state is left as it was and the errors come back with paths
 * such as "operations[1].patch.cores". Incidents and choices are applied this
 * way, so a half-applied change (say, app -> db removed but no cache added)
 * can never happen.
 *
 * Once all of them are applied, every node with outgoing edges must still
 * have one for each request class; if not, the whole list is rejected (path
 * "operations").
 */
export function applyOperations(state: SimState, operations: readonly Operation[]): ApplyOperationResult {
  let current = state;
  let lostRetries = ZERO_RATES;
  for (const [j, operation] of operations.entries()) {
    const result = applyOperation(current, operation);
    if (!result.ok) {
      return { ok: false, errors: result.errors.map((e) => ({ ...e, path: joinPath(`operations[${j}]`, e.path) })) };
    }
    current = result.state;
    lostRetries = addRates(lostRetries, result.lostRetries);
  }
  const gap = findClassGap(current.edges);
  if (gap !== undefined) return reject("operations", classGapMessage(gap));
  return { ok: true, state: current, lostRetries };
}

/** Errors as one line for an event, e.g. `patch.cores: Too small: expected number to be >=1`. */
export function describeOperationErrors(errors: readonly OperationError[]): string {
  return errors.map((e) => (e.path === "" ? e.message : `${e.path}: ${e.message}`)).join("; ");
}

// --- The operations ---

/**
 * Shallow-merges `patch` into the node's config, then validates the result
 * with the node's type (which also fills in defaults). Shallow means a nested
 * object such as `serviceTimeMs` is replaced as a whole, so a patch must give
 * all of its fields.
 */
function setConfig(state: SimState, id: string, patch: Readonly<Record<string, unknown>>): ApplyOperationResult {
  const index = nodeIndex(state, id);
  const node = state.nodes[index];
  if (node === undefined) return reject("node", unknownNode(id));

  const merged = { ...asRecord(node.config), ...patch };
  const parsed = parseComponentConfig(node.type, merged);
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors.map((e) => ({ path: joinPath("patch", e.path), message: e.message })) };
  }
  return changed(state, { nodes: replaceAt(state.nodes, index, { ...node, config: parsed.config }) });
}

/** Sets the node's health. The factor defaults to 1, and "up" always resets it to 1. */
function setHealth(
  state: SimState,
  id: string,
  status: NodeState["health"]["status"],
  factor: number | undefined,
): ApplyOperationResult {
  const index = nodeIndex(state, id);
  const node = state.nodes[index];
  if (node === undefined) return reject("node", unknownNode(id));

  const health = { status, factor: status === "up" ? 1 : (factor ?? 1) };
  return changed(state, { nodes: replaceAt(state.nodes, index, { ...node, health }) });
}

/**
 * Appends a node (up, config validated by its type, state from its type's
 * `initialState`) and its edges. The same rules as the scenario file hold:
 * each edge must touch the new node, no edge may point into the entry node,
 * no two edges may have the same ends, the edges may not form a cycle, and
 * the graph must stay within the limits (scenario/limits.ts).
 * A missing `retries` means 0; a new edge has nothing in flight.
 */
function addNode(state: SimState, spec: NodeSpec, edgeSpecs: readonly EdgeSpec[]): ApplyOperationResult {
  const built = buildNode(state, spec);
  if (!built.ok) return built;
  const nodes = [...state.nodes, built.node];

  const errors: OperationError[] = [];
  const known = new Set(nodes.map((n) => n.id));
  edgeSpecs.forEach((edge, k) => {
    for (const end of ["from", "to"] as const) {
      if (!known.has(edge[end])) errors.push({ path: `edges[${k}].${end}`, message: unknownNode(edge[end]) });
    }
    if (edge.from !== spec.id && edge.to !== spec.id) {
      errors.push({ path: `edges[${k}]`, message: `edge must start or end at the new node "${spec.id}"` });
    }
    if (edge.to === state.entry) {
      errors.push({ path: `edges[${k}].to`, message: `the entry node "${state.entry}" may not have incoming edges` });
    }
  });
  if (errors.length > 0) return { ok: false, errors };

  const edges = [...state.edges, ...edgeSpecs.map(newEdge)];
  const tooBig = sizeError(nodes, edges);
  if (tooBig !== undefined) return reject("", tooBig);
  const duplicate = firstDuplicateEdge(edges);
  if (duplicate !== undefined) return reject("edges", duplicateEdge(duplicate));
  if (hasCycle(nodes, edges)) return reject("edges", "the edges would form a cycle");
  if (tooManyRoutesIn(state.entry, nodes, edges)) return reject("", tooManyRoutes());
  return changed(state, { nodes, edges });
}

/**
 * Puts a new node on the edge `from -> to`: that edge is replaced, in place,
 * by `from -> node` (no retries) and `node -> to`, which keeps the old edge's
 * `retries` and its `retriesInFlight`. Those retries were on their way to
 * `to` and still get there next tick, so nothing is lost. The node itself is
 * built as in addNode, and the graph must stay within the limits.
 *
 * An edge that carries only some request classes is rejected: the new node
 * would have an edge out for those classes only (scenario/edgeClasses.ts).
 */
function insertNode(state: SimState, spec: NodeSpec, from: string, to: string): ApplyOperationResult {
  const old = state.edges.find((edge) => edge.from === from && edge.to === to);
  if (old === undefined) return reject("", `there is no edge from "${from}" to "${to}"`);
  const limited = insertOnLimitedEdgeError(old);
  if (limited !== undefined) return reject("", limited);
  const built = buildNode(state, spec);
  if (!built.ok) return built;

  const nodes = [...state.nodes, built.node];
  const edges = state.edges.flatMap((edge) =>
    edge === old ? [newEdge({ from, to: spec.id, retries: 0 }), { ...old, from: spec.id }] : [edge],
  );
  const tooBig = sizeError(nodes, edges);
  if (tooBig !== undefined) return reject("", tooBig);
  const duplicate = firstDuplicateEdge(edges);
  if (duplicate !== undefined) return reject("", duplicateEdge(duplicate));
  // Cannot happen for a new node on an edge of an acyclic graph; checked anyway.
  if (hasCycle(nodes, edges)) return reject("", "the edges would form a cycle");
  if (tooManyRoutesIn(state.entry, nodes, edges)) return reject("", tooManyRoutes());
  return changed(state, { nodes, edges });
}

/**
 * Adds one edge between two existing nodes, with nothing in flight. The same
 * rules as for addNode's edges hold: both ends must exist, the edge may not
 * point into the entry node, duplicate another edge or close a cycle, and
 * the graph must stay within the limits.
 */
function addEdge(state: SimState, spec: EdgeSpec): ApplyOperationResult {
  const errors: OperationError[] = [];
  for (const end of ["from", "to"] as const) {
    if (nodeIndex(state, spec[end]) < 0) errors.push({ path: end, message: unknownNode(spec[end]) });
  }
  if (spec.to === state.entry) {
    errors.push({ path: "to", message: `the entry node "${state.entry}" may not have incoming edges` });
  }
  if (errors.length > 0) return { ok: false, errors };

  const edges = [...state.edges, newEdge(spec)];
  const tooBig = sizeError(state.nodes, edges);
  if (tooBig !== undefined) return reject("", tooBig);
  const duplicate = firstDuplicateEdge(edges);
  if (duplicate !== undefined) return reject("", duplicateEdge(duplicate));
  if (hasCycle(state.nodes, edges)) return reject("", "the edge would form a cycle");
  if (tooManyRoutesIn(state.entry, state.nodes, edges)) return reject("", tooManyRoutes());
  return changed(state, { edges });
}

/** Removes a node and every edge that touches it. The entry node cannot be removed. */
function removeNode(state: SimState, id: string): ApplyOperationResult {
  if (nodeIndex(state, id) < 0) return reject("node", unknownNode(id));
  if (id === state.entry) return reject("node", `cannot remove the entry node "${id}"`);

  const touches = (edge: EdgeState): boolean => edge.from === id || edge.to === id;
  return changed(
    state,
    { nodes: state.nodes.filter((n) => n.id !== id), edges: state.edges.filter((e) => !touches(e)) },
    inFlight(state.edges.filter(touches)),
  );
}

/** Removes the edge `from -> to` (every edge with those ends; a valid graph has at most one). */
function removeEdge(state: SimState, from: string, to: string): ApplyOperationResult {
  const matches = (edge: EdgeState): boolean => edge.from === from && edge.to === to;
  const removed = state.edges.filter(matches);
  if (removed.length === 0) return reject("", `there is no edge from "${from}" to "${to}"`);
  return changed(state, { edges: state.edges.filter((e) => !matches(e)) }, inFlight(removed));
}

// --- Helpers ---

/**
 * A new node for addNode and insertNode: the id must be unused, the type
 * registered and the config valid for it. Starts up, with its type's initial
 * state.
 */
function buildNode(
  state: SimState,
  spec: NodeSpec,
): { readonly ok: true; readonly node: NodeState } | { readonly ok: false; readonly errors: readonly OperationError[] } {
  if (nodeIndex(state, spec.id) >= 0) return reject("node.id", `duplicate node id "${spec.id}"`);
  const component = getComponentType(spec.type);
  if (component === undefined) return reject("node.type", `unknown component type "${spec.type}"`);
  const parsed = parseComponentConfig(spec.type, spec.config);
  if (!parsed.ok) {
    return {
      ok: false,
      errors: parsed.errors.map((e) => ({ path: joinPath("node.config", e.path), message: e.message })),
    };
  }
  return {
    ok: true,
    node: {
      id: spec.id,
      type: spec.type,
      config: parsed.config,
      state: component.initialState(parsed.config),
      health: { status: "up", factor: 1 },
    },
  };
}

function changed(
  state: SimState,
  graph: { nodes?: readonly NodeState[]; edges?: readonly EdgeState[] },
  lostRetries: Rates = ZERO_RATES,
): ApplyOperationResult {
  return { ok: true, state: { ...state, ...graph }, lostRetries };
}

function reject(path: string, message: string): { readonly ok: false; readonly errors: readonly OperationError[] } {
  return { ok: false, errors: [{ path, message }] };
}

/** The first edge whose ends repeat an earlier edge's, or undefined. */
function firstDuplicateEdge(edges: readonly EdgeState[]): EdgeState | undefined {
  const seen = new Set<string>();
  return edges.find((edge) => {
    const key = JSON.stringify([edge.from, edge.to]);
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

function duplicateEdge(edge: EdgeState): string {
  return `duplicate edge from "${edge.from}" to "${edge.to}"`;
}

function unknownNode(id: string): string {
  return `unknown node "${id}"`;
}

/** Index of the node with this id, or -1. */
function nodeIndex(state: SimState, id: string): number {
  return state.nodes.findIndex((n) => n.id === id);
}

/** A copy of `list` with the item at `index` replaced. */
function replaceAt<T>(list: readonly T[], index: number, item: T): T[] {
  return list.map((old, i) => (i === index ? item : old));
}

/** The config as a record to merge into. Configs are always objects; anything else counts as empty. */
function asRecord(config: unknown): Record<string, unknown> {
  return typeof config === "object" && config !== null && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {};
}

/**
 * A new edge with nothing in flight: `retries` zero rates. Used by
 * createSimulation and by the operations that add edges. `classes` is only
 * set when given, so an edge for every class has no `classes` at all.
 */
export function newEdge(spec: {
  readonly from: string;
  readonly to: string;
  readonly retries?: number | undefined;
  readonly classes?: readonly RequestClass[] | undefined;
}): EdgeState {
  const retries = spec.retries ?? 0;
  return {
    from: spec.from,
    to: spec.to,
    retries,
    retriesInFlight: Array.from({ length: retries }, (): Rates => ZERO_RATES),
    ...(spec.classes === undefined ? {} : { classes: [...spec.classes] }),
  };
}

/** All retries in flight on these edges. */
function inFlight(edges: readonly EdgeState[]): Rates {
  return edges.map(retriesDue).reduce(addRates, ZERO_RATES);
}

// Limits (scenario/limits.ts). Only addNode, addEdge and insertNode grow the
// graph, so only they check them: the sizes first (cheap), the routes once
// the graph is known to have no cycle. The operation schema already caps the
// edges of one addNode.

/** Why a grown graph has too many nodes or edges, or undefined. */
function sizeError(nodes: readonly NodeState[], edges: readonly EdgeState[]): string | undefined {
  if (nodes.length > MAX_NODES) return `the graph would have more than ${MAX_NODES} nodes`;
  if (edges.length > MAX_EDGES) return `the graph would have more than ${MAX_EDGES} edges`;
  return undefined;
}

function tooManyRoutesIn(entry: string, nodes: readonly NodeState[], edges: readonly EdgeState[]): boolean {
  const routes = countRoutes(
    nodes.map((n) => n.id),
    edges,
    entry,
  );
  return !(routes <= MAX_ROUTES);
}

function hasCycle(nodes: readonly NodeState[], edges: readonly EdgeState[]): boolean {
  try {
    topologicalOrder(
      nodes.map((n) => n.id),
      edges,
    );
    return false;
  } catch {
    return true;
  }
}
