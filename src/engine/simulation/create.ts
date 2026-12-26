// Builds the starting state of a simulation from a loaded scenario.

import { getComponentType, parseComponentConfig } from "../components/registry.ts";
import type { Rates } from "../components/types.ts";
import { ZERO_RATES } from "../components/rates.ts";
import { describeError, joinPath, type ScenarioError } from "../scenario/errors.ts";
import type { Scenario } from "../scenario/schema.ts";
import { applyOperation } from "./operations.ts";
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
 * The incidents are then replayed on a scratch copy (see `replayIncidents`),
 * so a config an incident would set is checked now, not when it fires.
 *
 * Errors have paths into the scenario, e.g. `architecture.nodes[2].config.cores`,
 * `architecture.nodes[2].type` for an unknown component type, or
 * `incidents[0].operations[1].patch.cores` for an incident.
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
      incidents: scenario.incidents,
      availableChoices: scenario.availableChoices,
      nodes,
      edges,
      trafficMultiplier: 1,
      appliedChoices: [],
    };

    const incidentErrors = replayIncidents(state);
    if (incidentErrors.length > 0) {
      return { ok: false, errors: incidentErrors };
    }
    return { ok: true, state };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "could not create simulation: " + describeError(e) }] };
  }
}

/**
 * Applies every incident to a scratch copy of the starting state, in time
 * order (by atTick; incidents on the same tick keep their file order, since
 * Array.prototype.sort is stable), and collects what would be rejected. So
 * each setConfig's MERGED config and each addNode's config is validated by
 * its component type, against the config the node will have at that point.
 *
 * The scenario's own graph checks (scenario/schema.ts) have already passed,
 * so in practice only config errors show up here, with paths such as
 * `incidents[0].operations[1].patch.cores` or
 * `incidents[0].operations[0].node.config.hitRate`. A setConfig error points
 * into `patch` even when the offending field came from the existing config
 * (a cross-field rule, say): the patch is what made the config invalid.
 *
 * A rejected operation is skipped and the replay carries on, so one run
 * reports every problem. That differs on purpose from run time
 * (changes.ts), where an incident is all or nothing: there the goal is a
 * consistent system, here a complete error report.
 *
 * The user's choices are not part of the replay (they are not known yet), so
 * an incident that conflicts with a choice is caught at run time instead.
 */
function replayIncidents(start: SimState): ScenarioError[] {
  const errors: ScenarioError[] = [];
  let scratch = start;
  const inTimeOrder = start.incidents
    .map((incident, index) => ({ incident, index }))
    .sort((a, b) => a.incident.atTick - b.incident.atTick);

  for (const { incident, index } of inTimeOrder) {
    incident.operations.forEach((operation, j) => {
      const result = applyOperation(scratch, operation);
      if (result.ok) {
        scratch = result.state;
      } else {
        for (const error of result.errors) {
          errors.push({ path: joinPath(`incidents[${index}].operations[${j}]`, error.path), message: error.message });
        }
      }
    });
  }
  return errors;
}
