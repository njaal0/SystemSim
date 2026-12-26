// Operations: the small, closed set of serialisable changes that incidents
// and user choices can make to a running system (ADR 0003). The scenario
// schema uses them for incidents, and the simulation core applies them for
// both incidents and choices (engine/simulation/operations.ts).
//
// Every object schema is strict, so a misspelled key such as "titel" is an
// error instead of being silently dropped. Only `config` and `patch` are open
// records, because each component type validates its own config.

import { z } from "zod";

import { MAX_ADD_NODE_EDGES, MAX_ID_LENGTH } from "./limits.ts";

/**
 * An id: a node id or type, an edge end, the entry or a choice id. 1 to
 * MAX_ID_LENGTH characters (limits.ts), since each tick's metrics repeat node
 * ids many times over.
 */
export const IdSchema = z.string().min(1).max(MAX_ID_LENGTH, `must be at most ${MAX_ID_LENGTH} characters`);

/** A node in the architecture graph, e.g. `{ id: "db", type: "database", config: {...} }`. */
export const NodeSpecSchema = z.strictObject({
  id: IdSchema,
  /** Component type name, looked up in the component registry. */
  type: IdSchema,
  /**
   * Component config. Left as an unknown record here: each component type
   * validates its own config through the component registry.
   */
  config: z.record(z.string(), z.unknown()),
});

/** The most retries an edge may have. */
export const MAX_EDGE_RETRIES = 5;

/** A directed connection: traffic flows from `from` to `to`. */
export const EdgeSpecSchema = z.strictObject({
  from: IdSchema,
  to: IdSchema,
  /**
   * Extra attempts `from` makes when `to` fails a request, 0 to 5. A missing
   * value means 0 (no retries). Retries reach `to` one tick later (ADR 0002
   * item 8); see engine/simulation/retries.ts.
   */
  retries: z.number().int().min(0).max(MAX_EDGE_RETRIES).optional(),
});

export const HealthSchema = z.enum(["up", "degraded", "down"]);

/** Merge `patch` into the node's config. */
const SetConfigSchema = z.strictObject({
  op: z.literal("setConfig"),
  node: IdSchema,
  patch: z.record(z.string(), z.unknown()),
});

/**
 * Change a node's health. `factor` is the share of normal capacity the node
 * keeps while degraded (0 to 1).
 */
const SetHealthSchema = z.strictObject({
  op: z.literal("setHealth"),
  node: IdSchema,
  health: HealthSchema,
  factor: z.number().min(0).max(1).optional(),
});

/**
 * Add a node together with the edges that connect it. Each edge must start or
 * end at the new node. At most MAX_ADD_NODE_EDGES edges (limits.ts).
 */
const AddNodeSchema = z.strictObject({
  op: z.literal("addNode"),
  node: NodeSpecSchema,
  edges: z.array(EdgeSpecSchema).max(MAX_ADD_NODE_EDGES, `at most ${MAX_ADD_NODE_EDGES} edges`),
});

/** Remove a node and every edge that touches it. */
const RemoveNodeSchema = z.strictObject({
  op: z.literal("removeNode"),
  node: IdSchema,
});

/**
 * Remove one edge, e.g. app -> db to cut the app off from the database.
 * Removes every edge with these end points; a valid graph has at most one
 * (duplicate edges are rejected). Retries in flight on it are lost.
 */
const RemoveEdgeSchema = z.strictObject({
  op: z.literal("removeEdge"),
  from: IdSchema,
  to: IdSchema,
});

/**
 * Put a new node on the existing edge `from -> to`, e.g. a cache between app
 * and db. The edge is replaced by `from -> node` (no retries) and
 * `node -> to`, which keeps the old edge's retries and the retries in flight
 * on it: they were aimed at `to`, and still reach it, so nothing is lost.
 */
const InsertNodeSchema = z.strictObject({
  op: z.literal("insertNode"),
  node: NodeSpecSchema,
  from: IdSchema,
  to: IdSchema,
});

export const OperationSchema = z.discriminatedUnion("op", [
  SetConfigSchema,
  SetHealthSchema,
  AddNodeSchema,
  RemoveNodeSchema,
  RemoveEdgeSchema,
  InsertNodeSchema,
]);

export type NodeSpec = z.infer<typeof NodeSpecSchema>;
export type EdgeSpec = z.infer<typeof EdgeSpecSchema>;
export type Health = z.infer<typeof HealthSchema>;
export type Operation = z.infer<typeof OperationSchema>;
