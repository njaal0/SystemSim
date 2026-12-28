// The public way to turn untrusted JSON into a validated Scenario.

import { describeError, issueToErrors, type ScenarioError } from "./errors.ts";
import { migrateToCurrent } from "./migrate.ts";
import { ScenarioSchema, type Scenario } from "./schema.ts";

export type LoadScenarioResult =
  | { ok: true; scenario: Scenario }
  | { ok: false; errors: ScenarioError[] };

/**
 * Migrates `input` to the current format version and validates it, including
 * the graph checks. What the incidents do to the graph, and every node's
 * config, is checked by createSimulation (simulation/create.ts). Never throws:
 * every problem comes back in `errors` with a readable path.
 */
export function loadScenario(input: unknown): LoadScenarioResult {
  // The checks below are written not to throw, but `input` is untrusted and
  // may contain getters or proxies that do. This catch is the last line of
  // defence that keeps the promise above.
  try {
    const migrated = migrateToCurrent(input);
    if (!migrated.ok) {
      return migrated;
    }

    const parsed = ScenarioSchema.safeParse(migrated.data);
    if (!parsed.success) {
      return { ok: false, errors: parsed.error.issues.flatMap(issueToErrors) };
    }
    return { ok: true, scenario: parsed.data };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "could not load scenario: " + describeError(e) }] };
  }
}
