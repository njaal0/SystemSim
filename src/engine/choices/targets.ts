// How a choice finds the node it acts on.
//
// Rule: a choice acts on the FIRST node of the given component type, in the
// order the nodes are declared in the scenario (nodes added later, by an
// incident or another choice, come after the original ones). Scenarios with
// one node per type, which is all of the first version's, never notice the
// rule. A scenario that wants a choice to act on a specific node should list
// that node first.

import type { z } from "zod";

import type { NodeState, SimState } from "../simulation/state.ts";

/** The first node of this component type, in declaration order, or undefined. */
export function firstNodeOfType(state: SimState, type: string): NodeState | undefined {
  return state.nodes.find((node) => node.type === type);
}

/** A target node with its config read through its type's schema. */
export interface Target<Config> {
  readonly node: NodeState;
  readonly config: Config;
}

/**
 * The node with its typed config. The core stores configs as `unknown`;
 * parsing an already-validated config again is the type-safe way to read it,
 * and it cannot fail for a state made by the engine. If it does (a
 * hand-edited saved state), the result is undefined: the node counts as
 * missing and the choice is unavailable.
 */
export function asTarget<Config>(node: NodeState | undefined, schema: z.ZodType<Config>): Target<Config> | undefined {
  const parsed = schema.safeParse(node?.config);
  return node !== undefined && parsed.success ? { node, config: parsed.data } : undefined;
}

/** The first node of this component type and its typed config, or undefined if there is none. */
export function findTarget<Config>(state: SimState, type: string, schema: z.ZodType<Config>): Target<Config> | undefined {
  return asTarget(firstNodeOfType(state, type), schema);
}

/** Every node of this component type with its typed config, in declaration order. */
export function allTargets<Config>(state: SimState, type: string, schema: z.ZodType<Config>): Target<Config>[] {
  return state.nodes
    .filter((node) => node.type === type)
    .map((node) => asTarget(node, schema))
    .filter((target) => target !== undefined);
}

/** `base` if no node has that id, otherwise `base-2`, `base-3`, ... */
export function unusedNodeId(state: SimState, base: string): string {
  const taken = new Set(state.nodes.map((node) => node.id));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
