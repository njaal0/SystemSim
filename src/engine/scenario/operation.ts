// Operations: the small, closed set of serialisable changes that incidents
// and user choices can make to a running system (ADR 0003). The scenario
// schema uses them for incidents, and the simulation core will reuse them
// for choices.
//
// Every object schema is strict, so a misspelled key such as "titel" is an
// error instead of being silently dropped. Only `config` and `patch` are open
// records, because each component type validates its own config.

import { z } from "zod";

/** A node in the architecture graph, e.g. `{ id: "db", type: "database", config: {...} }`. */
export const NodeSpecSchema = z.strictObject({
  id: z.string().min(1),
  /** Component type name, looked up in the component registry. */
  type: z.string().min(1),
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
  from: z.string().min(1),
  to: z.string().min(1),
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
  node: z.string().min(1),
  patch: z.record(z.string(), z.unknown()),
});

/**
 * Change a node's health. `factor` is the share of normal capacity the node
 * keeps while degraded (0 to 1).
 */
const SetHealthSchema = z.strictObject({
  op: z.literal("setHealth"),
  node: z.string().min(1),
  health: HealthSchema,
  factor: z.number().min(0).max(1).optional(),
});

/** Add a node together with the edges that connect it. Each edge must start or end at the new node. */
const AddNodeSchema = z.strictObject({
  op: z.literal("addNode"),
  node: NodeSpecSchema,
  edges: z.array(EdgeSpecSchema),
});

/** Remove a node and every edge that touches it. */
const RemoveNodeSchema = z.strictObject({
  op: z.literal("removeNode"),
  node: z.string().min(1),
});

export const OperationSchema = z.discriminatedUnion("op", [
  SetConfigSchema,
  SetHealthSchema,
  AddNodeSchema,
  RemoveNodeSchema,
]);

export type NodeSpec = z.infer<typeof NodeSpecSchema>;
export type EdgeSpec = z.infer<typeof EdgeSpecSchema>;
export type Health = z.infer<typeof HealthSchema>;
export type Operation = z.infer<typeof OperationSchema>;
