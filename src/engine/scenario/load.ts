// The public way to turn untrusted JSON into a validated Scenario.

import type { core } from "zod";

import { describeError, formatPath, type ScenarioError } from "./errors.ts";
import { migrateToCurrent } from "./migrate.ts";
import { ScenarioSchema, type Scenario } from "./schema.ts";

export type LoadScenarioResult =
  | { ok: true; scenario: Scenario }
  | { ok: false; errors: ScenarioError[] };

/**
 * Migrates `input` to the current format version and validates it, including
 * the graph checks. Never throws: every problem comes back in `errors` with a
 * readable path.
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
      return { ok: false, errors: parsed.error.issues.flatMap(toScenarioErrors) };
    }
    return { ok: true, scenario: parsed.data };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "could not load scenario: " + describeError(e) }] };
  }
}

/**
 * Turns one zod issue into our error format. An unknown key is reported at
 * the key itself (`titel: unknown field`) rather than at its parent object,
 * so the path points straight at the typo.
 */
function toScenarioErrors(issue: core.$ZodIssue): ScenarioError[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => ({ path: formatPath([...issue.path, key]), message: "unknown field" }));
  }
  return [{ path: formatPath(issue.path), message: issue.message }];
}
