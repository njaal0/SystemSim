// Builds the starting state of a simulation from a loaded scenario.

import { classGapMessage, findClassGap } from "../scenario/edgeClasses.ts";
import { describeError, prefixErrors, type ScenarioError } from "../scenario/errors.ts";
import type { Scenario } from "../scenario/schema.ts";
import { applyOperation, newEdge, newNode } from "./operations.ts";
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
 * so an incident that cannot be applied is reported now, not when it fires.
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
      const built = newNode(spec);
      if (built.ok) nodes.push(built.node);
      else errors.push(...prefixErrors(`architecture.nodes[${i}]`, built.errors));
    });

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    const edges: EdgeState[] = scenario.architecture.edges.map(newEdge);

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
 * Array.prototype.sort is stable), and collects what would be rejected. This
 * is where a scenario's incidents are checked, by the same code that applies
 * them at run time: unknown nodes and edges, cycles, limits, and each config
 * against the one the node will have at that point.
 *
 * Paths look like `incidents[0].operations[1].patch.cores`. A setConfig error
 * points into `patch` even when the offending field came from the existing
 * config (a cross-field rule, say): the patch is what made the config invalid.
 *
 * A rejected operation is skipped and the replay carries on, so one run
 * reports every problem. That differs on purpose from run time
 * (changes.ts), where an incident is all or nothing: there the goal is a
 * consistent system, here a complete error report. The rule that every node
 * routes every request class holds for an incident as a whole, so it is
 * checked at its end, as at run time. Only the first gap is reported: it
 * stays in the scratch copy, so every later incident would repeat it.
 *
 * The user's choices are not part of the replay (they are not known yet), so
 * an incident that conflicts with a choice is caught at run time instead.
 */
function replayIncidents(start: SimState): ScenarioError[] {
  const errors: ScenarioError[] = [];
  let scratch = start;
  let gapReported = false;
  const inTimeOrder = start.incidents
    .map((incident, index) => ({ incident, index }))
    .sort((a, b) => a.incident.atTick - b.incident.atTick);

  for (const { incident, index } of inTimeOrder) {
    incident.operations.forEach((operation, j) => {
      const result = applyOperation(scratch, operation);
      if (result.ok) scratch = result.state;
      else errors.push(...prefixErrors(`incidents[${index}].operations[${j}]`, result.errors));
    });

    const gap = gapReported ? undefined : findClassGap(scratch.edges);
    if (gap !== undefined) {
      errors.push({ path: `incidents[${index}]`, message: classGapMessage(gap) });
      gapReported = true;
    }
  }
  return errors;
}
