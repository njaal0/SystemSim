// The message API (ADR 0003): the only way the UI talks to the engine.
//
//   handle(engine, command) -> { engine, events }
//
// `handle` is a pure function. The caller keeps the EngineState and passes it
// back in with the next command. The state is plain JSON, so the engine can
// later run in a Web Worker (commands and events are posted as messages) or
// be saved and resumed, without changing the UI.
//
// Decisions:
// - Reset emits `loaded` again, with the initial state. To the UI, a reset
//   looks exactly like loading the same scenario afresh, so it needs no
//   separate code path.
// - One `step` command runs at most MAX_TICKS_PER_STEP ticks.
// - The run is finished when state.tick >= durationTicks. The step that gets
//   there stops early, emits `ticked` with the ticks it did run, then
//   `finished`. Stepping a finished run is an error; reset to run it again.
// - `handle` never throws. Bad input and corrupt state come back as `error`
//   events, and the engine state stays as it was.
//
// What is checked and what is trusted:
// - Commands are untrusted and checked in full against CommandSchema (the
//   scenario in `load` is checked by loadScenario, and its configs, incidents
//   and choices by createSimulation).
// - The EngineState passed back in is mostly trusted: it is normally the one
//   `handle` returned. Before `step` and `reset`, assertEngineState checks only
//   that `scenario` is present and that `tick` and `durationTicks` of
//   `current` and `initial` are safe non-negative integers, because bad values
//   there would give silent garbage (a run that never finishes, NaN or "51"
//   ticks). Everything else is trusted; a structural fault deeper in the state
//   (e.g. an edge to a missing node) makes the core throw, which also becomes
//   an `error` event.

import { z } from "zod";

import { getChoice } from "./choices/registry.ts";
import { describeError, formatPath, type ScenarioError } from "./scenario/errors.ts";
import { loadScenario } from "./scenario/load.ts";
import type { Scenario, ScenarioApp } from "./scenario/schema.ts";
import { createSimulation, step } from "./session.ts";
import { ActionSchema, type Action } from "./simulation/changes.ts";
import type { TickMetrics } from "./simulation/metrics.ts";
import type { SimState } from "./simulation/state.ts";

/**
 * The most ticks one `step` command may run. 600 ticks is a whole scenario
 * (Growing pains is 600 ticks), so "run to the end" is one command, while a
 * typo such as 1e9 cannot freeze the engine.
 */
export const MAX_TICKS_PER_STEP = 600;

/**
 * The most actions one `step` command may carry. A user makes a handful of
 * decisions per step; the cap keeps a huge (or sparse) array from exhausting
 * memory during validation or producing an enormous event.
 */
export const MAX_ACTIONS_PER_STEP = 32;

/** Commands are untrusted (they may come from a worker message), so each is checked against this schema. */
const CommandSchema = z.discriminatedUnion("type", [
  /** Load a scenario from untrusted JSON; loadScenario and createSimulation validate it. */
  z.strictObject({ type: z.literal("load"), scenario: z.unknown() }),
  /** Run 1 to MAX_TICKS_PER_STEP ticks. The actions apply on the first tick only. */
  z.strictObject({
    type: z.literal("step"),
    ticks: z.number().int().min(1).max(MAX_TICKS_PER_STEP),
    // zod checks .max before parsing the elements, so a sparse array of
    // length 1e7 is rejected at once with a single issue.
    actions: z.array(ActionSchema).max(MAX_ACTIONS_PER_STEP).optional(),
  }),
  /** Go back to the state right after loading. */
  z.strictObject({ type: z.literal("reset") }),
]);

export type Command = z.infer<typeof CommandSchema>;

/**
 * Everything the engine needs between commands. Plain JSON. Returned objects
 * may share structure with the input and with earlier results, so callers
 * must treat them as immutable (structured cloning in a worker makes this moot).
 */
export interface EngineState {
  readonly scenario: Scenario;
  /** The state right after loading, kept for reset. */
  readonly initial: SimState;
  readonly current: SimState;
}

/** What the UI needs to know about the loaded scenario. */
export interface ScenarioSummary {
  id: string;
  title: string;
  summary: string;
  /** The app's name and the domain names of its read and write requests. */
  app: ScenarioApp;
  durationTicks: number;
  /** Label for when ticks stand for more real time, e.g. "about 6 months". */
  compressedTime?: string;
}

/** One of the scenario's choices, and whether it can be made right now. */
export interface ChoiceInfo {
  id: string;
  label: string;
  description: string;
  available: boolean;
}

export type EngineEvent =
  | { type: "loaded"; scenario: ScenarioSummary; state: SimState; choices: ChoiceInfo[] }
  | { type: "ticked"; state: SimState; metrics: TickMetrics[]; choices: ChoiceInfo[] }
  | { type: "finished" }
  | { type: "error"; message: string; path?: string };

export interface HandleResult {
  engine: EngineState | null;
  events: EngineEvent[];
}

/**
 * Handles one command. `engine` is null until a scenario is loaded. Never
 * throws: anything that goes wrong becomes an `error` event, and the engine
 * state comes back unchanged.
 */
export function handle(engine: EngineState | null, command: unknown): HandleResult {
  try {
    const parsed = CommandSchema.safeParse(command);
    if (!parsed.success) {
      const events = parsed.error.issues.map((issue) =>
        error(`invalid command: ${issue.message}`, formatPath(issue.path)),
      );
      return { engine, events };
    }

    const valid = parsed.data;
    if (valid.type === "load") return load(engine, valid.scenario);
    if (engine === null) return { engine, events: [error("no scenario loaded")] };
    assertEngineState(engine);
    switch (valid.type) {
      case "step":
        return run(engine, valid.ticks, valid.actions ?? []);
      case "reset":
        return loaded({ ...engine, current: engine.initial });
    }
  } catch (e) {
    // Corrupt state (e.g. a revived state whose edge names a missing node)
    // makes the core throw "corrupt simulation state: ...".
    return { engine, events: [error(describeError(e))] };
  }
}

/** Loads a scenario. On failure, one error per problem, and the old engine stays. */
function load(engine: EngineState | null, input: unknown): HandleResult {
  const scenario = loadScenario(input);
  if (!scenario.ok) return { engine, events: scenario.errors.map(scenarioError) };

  const created = createSimulation(scenario.scenario);
  if (!created.ok) return { engine, events: created.errors.map(scenarioError) };

  return loaded({ scenario: scenario.scenario, initial: created.state, current: created.state });
}

/** The `loaded` event for this engine state, which becomes the new state. */
function loaded(engine: EngineState): HandleResult {
  const event: EngineEvent = {
    type: "loaded",
    scenario: summarise(engine.scenario, engine.current),
    state: engine.current,
    choices: choiceInfo(engine.current),
  };
  return { engine, events: [event] };
}

/** Runs up to `ticks` ticks, stopping at the end of the timeline. */
function run(engine: EngineState, ticks: number, actions: readonly Action[]): HandleResult {
  const isFinished = (state: SimState): boolean => state.tick >= state.durationTicks;
  if (isFinished(engine.current)) {
    return { engine, events: [error("the scenario has finished; reset to run it again")] };
  }

  let state = engine.current;
  const metrics: TickMetrics[] = [];
  for (let i = 0; i < ticks && !isFinished(state); i++) {
    const result = step(state, i === 0 ? actions : []);
    state = result.state;
    metrics.push(result.metrics);
  }

  const events: EngineEvent[] = [{ type: "ticked", state, metrics, choices: choiceInfo(state) }];
  if (isFinished(state)) events.push({ type: "finished" });
  return { engine: { ...engine, current: state }, events };
}

/**
 * Throws "corrupt engine state: ..." for the few faults that would otherwise
 * give silent garbage instead of an error. See the top of this file.
 */
function assertEngineState(engine: EngineState): void {
  const isTickCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
  const states: Array<[string, SimState | undefined]> = [
    ["current", engine.current],
    ["initial", engine.initial],
  ];
  for (const [name, state] of states) {
    if (typeof state !== "object" || state === null) throw new Error(`corrupt engine state: ${name} is missing`);
    for (const field of ["tick", "durationTicks"] as const) {
      if (!isTickCount(state[field])) {
        throw new Error(`corrupt engine state: ${name}.${field} must be a non-negative integer`);
      }
    }
  }
  if (typeof engine.scenario !== "object" || engine.scenario === null) {
    throw new Error("corrupt engine state: scenario is missing");
  }
}

/** durationTicks comes from `state`, like finishing does, so the two cannot disagree. */
function summarise(scenario: Scenario, state: SimState): ScenarioSummary {
  const { compressedTime } = scenario.timeline;
  return {
    id: scenario.id,
    title: scenario.title,
    summary: scenario.summary,
    app: scenario.app,
    durationTicks: state.durationTicks,
    ...(compressedTime === undefined ? {} : { compressedTime }),
  };
}

/**
 * The choices, in scenario order, with their availability in `state`. Read
 * from `state` (not the scenario), the same list step uses to accept a choice.
 */
function choiceInfo(state: SimState): ChoiceInfo[] {
  return state.availableChoices.map((id) => {
    const choice = getChoice(id);
    // Checked when the scenario was loaded, so only a corrupt revived state gets here.
    if (choice === undefined) throw new Error(`corrupt engine state: unknown choice "${id}"`);
    return { id, label: choice.label, description: choice.description, available: choice.isAvailable(state) };
  });
}

function scenarioError({ path, message }: ScenarioError): EngineEvent {
  return error(message, path);
}

/** An error event; the path is left out when it is empty. */
function error(message: string, path = ""): EngineEvent {
  return path === "" ? { type: "error", message } : { type: "error", message, path };
}
