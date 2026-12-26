// Builds the starting state of a simulation from a loaded scenario.

import { getComponentType, parseComponentConfig } from "../components/registry.ts";
import type { Rates } from "../components/types.ts";
import { ZERO_RATES } from "../components/rates.ts";
import { describeError, type ScenarioError } from "../scenario/errors.ts";
import type { Scenario } from "../scenario/schema.ts";
import type { EdgeState, NodeState, SimState } from "./state.ts";

export type CreateSimulationResult =
  | { ok: true; state: SimState }
  | { ok: false; errors: ScenarioError[] };

/**
 * The state before tick 0.
 *
 * The scenario is already validated as a whole (scenario/load.ts), but each
 * node's config is left to its component type. Here every config is checked
 * through the registry and given its defaults, and every component gets its
 * initial state. All nodes start up and at full speed.
 *
 * Errors have paths into the scenario, e.g. `architecture.nodes[2].config.cores`,
 * or `architecture.nodes[2].type` for an unknown component type.
 *
 * Never throws.
 */
export function createSimulation(scenario: Scenario): CreateSimulationResult {
  // The checks below do not throw, but a component's initialState is
  // outside this module's control. This catch keeps the promise above.
  try {
    const errors: ScenarioError[] = [];
    const nodes: NodeState[] = [];

    scenario.architecture.nodes.forEach((spec, i) => {
      const at = `architecture.nodes[${i}]`;
      const component = getComponentType(spec.type);
      if (component === undefined) {
        errors.push({ path: `${at}.type`, message: `unknown component type "${spec.type}"` });
        return;
      }
      const parsed = parseComponentConfig(spec.type, spec.config);
      if (!parsed.ok) {
        for (const error of parsed.errors) {
          errors.push({ path: joinPath(`${at}.config`, error.path), message: error.message });
        }
        return;
      }
      nodes.push({
        id: spec.id,
        type: spec.type,
        config: parsed.config,
        state: component.initialState(parsed.config),
        health: { status: "up", factor: 1 },
      });
    });

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    const edges: EdgeState[] = scenario.architecture.edges.map((edge) => {
      const retries = edge.retries ?? 0;
      return {
        from: edge.from,
        to: edge.to,
        retries,
        retriesInFlight: Array.from({ length: retries }, (): Rates => ZERO_RATES),
      };
    });

    const state: SimState = {
      tick: 0,
      durationTicks: scenario.timeline.durationTicks,
      tickSeconds: 1,
      load: scenario.load,
      entry: scenario.architecture.entry,
      nodes,
      edges,
      trafficMultiplier: 1,
    };
    return { ok: true, state };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "could not create simulation: " + describeError(e) }] };
  }
}

/** Appends a config-relative path: "a" + "b[0]" gives "a.b[0]", "a" + "[0]" gives "a[0]". */
function joinPath(prefix: string, path: string): string {
  if (path === "") return prefix;
  return path.startsWith("[") ? prefix + path : `${prefix}.${path}`;
}
