// Test-only; not imported by the app.
//
// Real simulation states from the built-in scenarios, driven through
// `handle` exactly as the app will drive them.

import { handle, type SimState, type TickMetrics } from "../../engine";
import { getScenario } from "../../scenarios";

export interface RunSnapshot {
  readonly state: SimState;
  /** Metrics of the last tick run, or undefined if no tick has run. */
  readonly metrics: TickMetrics | undefined;
  /** Metrics of every tick run, in order. */
  readonly history: readonly TickMetrics[];
}

/** The data of a built-in scenario, for tests that load a changed copy. */
export function scenarioData(id: string): unknown {
  const entry = getScenario(id);
  if (entry === undefined) throw new Error(`no scenario ${id}`);
  return entry.data;
}

/**
 * Loads a built-in scenario and runs `ticks` ticks (0 for just loaded).
 * `actions` are applied on the first tick, as the app applies a choice.
 */
export function runScenario(id: string, ticks = 0, actions: readonly unknown[] = []): RunSnapshot {
  return runScenarioData(scenarioData(id), ticks, actions);
}

/** Like runScenario, for any scenario data. Throws on an error or a rejected action. */
export function runScenarioData(data: unknown, ticks = 0, actions: readonly unknown[] = []): RunSnapshot {
  const loaded = handle(null, { type: "load", scenario: data });
  const loadedEvent = loaded.events.find((event) => event.type === "loaded");
  if (loadedEvent?.type !== "loaded") throw new Error(`load failed: ${JSON.stringify(loaded.events)}`);
  if (ticks === 0) return { state: loadedEvent.state, metrics: undefined, history: [] };

  let engine = loaded.engine;
  let state = loadedEvent.state;
  const history: TickMetrics[] = [];
  // handle runs at most 600 ticks per step.
  for (let done = 0; done < ticks; ) {
    const batch = Math.min(600, ticks - done);
    const stepped = handle(engine, { type: "step", ticks: batch, actions: done === 0 ? actions : [] });
    const ticked = stepped.events.find((event) => event.type === "ticked");
    if (ticked?.type !== "ticked") throw new Error(`step failed: ${JSON.stringify(stepped.events)}`);
    engine = stepped.engine;
    state = ticked.state;
    history.push(...ticked.metrics);
    done += ticked.metrics.length;
    if (stepped.events.some((event) => event.type === "finished")) break;
  }

  const rejected = history.flatMap((m) => m.events).filter((event) => event.kind === "rejected");
  if (rejected.length > 0) throw new Error(`rejected: ${JSON.stringify(rejected)}`);
  return { state, metrics: history.at(-1), history };
}
