// Binds the simulation core to the choices registry (ADR 0003).
//
// The core (simulation/) never imports the choices module: choices name
// component types, and the core must not. Instead, the core's `step` takes a
// ChoiceLookup. This thin layer, outside simulation/, supplies the real one,
// and checks a scenario's `availableChoices` against the registry when the
// simulation is created. Everything else is the core's own behaviour.

import { getChoice } from "./choices/registry.ts";
import type { ScenarioError } from "./scenario/errors.ts";
import type { Scenario } from "./scenario/schema.ts";
import type { Action } from "./simulation/changes.ts";
import { createSimulation as createCore, type CreateSimulationResult } from "./simulation/create.ts";
import type { SimState } from "./simulation/state.ts";
import { step as stepCore, type StepResult } from "./simulation/step.ts";

/**
 * The core's createSimulation, plus a check that every id in the scenario's
 * `availableChoices` is a registered choice, e.g.
 * `{ path: "availableChoices[1]", message: 'unknown choice "teleport"' }`.
 * Errors from the core and from this check are reported together. Never
 * throws.
 */
export function createSimulation(scenario: Scenario): CreateSimulationResult {
  const created = createCore(scenario);
  const choiceErrors: ScenarioError[] = [];
  scenario.availableChoices.forEach((id, i) => {
    if (getChoice(id) === undefined) {
      choiceErrors.push({ path: `availableChoices[${i}]`, message: `unknown choice "${id}"` });
    }
  });

  if (choiceErrors.length === 0) return created;
  return { ok: false, errors: [...(created.ok ? [] : created.errors), ...choiceErrors] };
}

/** The core's step, with choices looked up in the choices registry. */
export function step(state: SimState, actions: readonly Action[] = []): StepResult {
  return stepCore(state, actions, getChoice);
}
