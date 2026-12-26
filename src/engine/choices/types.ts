// The choice contract (ADR 0003).
//
// A choice is a named recipe: given the current state, it produces a list of
// operations (scenario/operation.ts). The engine only ever applies
// operations, so a choice can do nothing an incident could not.
//
// Unlike the simulation core, choices may name component types: "add an app
// server" only makes sense for app servers. That is why they live here and
// not in simulation/. The core knows only the ChoiceRecipe part (label,
// notes, isAvailable, operations) and is handed a lookup by
// src/engine/session.ts, so it never imports this module.

import type { ChoiceRecipe } from "../simulation/changes.ts";

export interface Choice extends ChoiceRecipe {
  /** Id used in a scenario's `availableChoices` and in actions, e.g. "addCache". */
  readonly id: string;
  /** One or two sentences for the UI on what the choice does. */
  readonly description: string;
}
