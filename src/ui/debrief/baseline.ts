// The comparison run for the debrief: the same scenario played to the end
// with no choices, through the engine's message API exactly as the app plays
// it.
//
// It lives here, not in the playback reducer, because it is not playback
// state: it never changes during a run and does not depend on anything the
// visitor does. It is computed lazily, the first time a debrief asks for it,
// and the run's history is memoised per scenario data object. The engine is
// deterministic (ADR 0002), so the same data always gives the same run, and
// replaying it would only cost time. The summary is made from the memoised
// history on every call, so it always uses the latency target asked for; a
// summary is one pass over at most a few thousand ticks. The built-in
// scenarios' data objects live for the whole session, so each is run at most
// once; a WeakMap lets any other data object be collected once nothing else
// holds it.

import { handle, MAX_TICKS_PER_STEP, type EngineState, type TickMetrics } from "../../engine/index.ts";
import { summariseRun, type RunSummary } from "./summary.ts";

const histories = new WeakMap<object, readonly TickMetrics[] | null>();

/**
 * The summary of `scenarioData` played to the end with no choices, or null if
 * the engine reports an error (then the debrief shows the visitor's run alone).
 */
export function noChoiceSummary(scenarioData: unknown, latencyTargetMs: number): RunSummary | null {
  const history = noChoiceHistory(scenarioData);
  return history === null ? null : summariseRun(history, latencyTargetMs);
}

/**
 * Every tick's metrics for `scenarioData` with no choices, played once per
 * data object and then memoised; null for data that is not an object or that
 * the engine rejects.
 */
export function noChoiceHistory(scenarioData: unknown): readonly TickMetrics[] | null {
  if (typeof scenarioData !== "object" || scenarioData === null) return null;
  if (!histories.has(scenarioData)) histories.set(scenarioData, runWithoutChoices(scenarioData));
  return histories.get(scenarioData) ?? null;
}

/** Every tick's metrics for the scenario with no actions, or null on an engine error. */
export function runWithoutChoices(scenarioData: unknown): TickMetrics[] | null {
  const loaded = handle(null, { type: "load", scenario: scenarioData });
  const loadedEvent = loaded.events.find((event) => event.type === "loaded");
  if (loadedEvent?.type !== "loaded") return null;

  let engine: EngineState | null = loaded.engine;
  const history: TickMetrics[] = [];
  // Each step runs up to MAX_TICKS_PER_STEP ticks, so this loop runs a few
  // times at most (the schema caps a run's length), and stops on any error.
  for (;;) {
    const stepped = handle(engine, { type: "step", ticks: MAX_TICKS_PER_STEP });
    const ticked = stepped.events.find((event) => event.type === "ticked");
    if (ticked?.type !== "ticked") return null;
    engine = stepped.engine;
    history.push(...ticked.metrics);
    if (stepped.events.some((event) => event.type === "finished")) return history;
  }
}
