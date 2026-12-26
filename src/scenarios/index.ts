// The built-in scenarios, for the UI's scenario picker.
//
// Each scenario is plain JSON data. The engine validates it when the UI sends
// it in a `load` command, so it is exported as `unknown`: nothing here trusts
// its shape. `id`, `title` and `summary` are copied out so a picker can list
// the scenarios without loading them. Every number in the files is
// illustrative.

import coldCache from "./cold-cache.json";
import growingPains from "./growing-pains.json";

/**
 * Playback assumption (see docs/design/step-1-engine-tasks.md): the UI plays
 * scenarios at this many ticks per second by default. "A first-time visitor
 * sees something go wrong within about 60 seconds" is measured against it,
 * so 60 s is about 180 ticks.
 */
export const ASSUMED_TICKS_PER_SECOND = 3;

/**
 * The illustrative latency target for the shop: an end-to-end p99 above this
 * is "too slow" for a visitor. Used by the scenario checks.
 */
export const LATENCY_TARGET_MS = 500;

export interface ScenarioEntry {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** The scenario file's contents, to send as `{ type: "load", scenario: data }`. */
  readonly data: unknown;
}

/**
 * Cold cache comes first: it goes wrong fastest, so it suits a first-time
 * visitor best.
 */
export const scenarios: readonly ScenarioEntry[] = [coldCache, growingPains].map((scenario) => ({
  id: scenario.id,
  title: scenario.title,
  summary: scenario.summary,
  data: scenario,
}));

/** The scenario with this id, e.g. from a deep link, or undefined. */
export function getScenario(id: string): ScenarioEntry | undefined {
  return scenarios.find((scenario) => scenario.id === id);
}
