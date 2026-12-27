// Playback state for the UI (ADR 0005): a pure reducer over the engine's
// message API. No React and no timers here, so it can be tested on its own.
//
// The UI holds the engine state and passes it back through `handle` with
// every command (ADR 0003). Everything the views need (the current SimState,
// the metrics history for the graphs, the event log) is kept alongside it.
//
// Rules:
// - Nothing throws. Engine `error` events go into `error`; the rest of the
//   state stays as it was, except that playback pauses so the timer does not
//   repeat a failing command.
// - Loading a scenario or resetting clears the history, the event log and
//   any pending choices.
// - A choice never moves time. The engine applies actions only inside a step
//   command (on its first tick), so `choose` queues the choice in
//   `pendingActions` and the next `tick` sends it: on the next timer firing
//   while playing, or on the next manual step while paused.
// - Once the run is finished, ticks are ignored (no engine call) until reset.
// - The state is plain data and never mutated: every change returns a new object.

import {
  handle,
  MAX_ACTIONS_PER_STEP,
  type Action,
  type ChoiceInfo,
  type Command,
  type EngineEvent,
  type EngineState,
  type ScenarioSummary,
  type SimState,
  type TickEvent,
  type TickMetrics,
} from "../../engine/index.ts";

/** Playback speeds, as multiples of ASSUMED_TICKS_PER_SECOND (ADR 0005). */
export const SPEEDS = [1, 2, 4, 8] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * - idle:     no scenario loaded yet
 * - ready:    loaded (or reset) and at tick 0
 * - playing:  the timer is advancing the run
 * - paused:   started, then paused or stepped by hand
 * - finished: the run reached the end; reset to run it again
 */
export type PlaybackStatus = "idle" | "ready" | "playing" | "paused" | "finished";

/** One line of the event log: a TickEvent with the tick it happened in. */
export interface LogEntry {
  readonly tick: number;
  readonly kind: TickEvent["kind"];
  readonly text: string;
  /** Only on an incident that changed nothing, e.g. the cache "coming back" after it was restarted. */
  readonly noEffect?: true;
}

export interface PlaybackState {
  /** What the engine needs between commands; null until a scenario loads. */
  readonly engine: EngineState | null;
  readonly scenario: ScenarioSummary | null;
  /** The current simulation state; its `tick` is the next tick to run. */
  readonly simState: SimState | null;
  /** One entry per tick run so far, in order, for the graphs. */
  readonly history: readonly TickMetrics[];
  /** Every event so far, in order, for the event log. */
  readonly events: readonly LogEntry[];
  readonly choices: readonly ChoiceInfo[];
  /** Choices made since the last tick; the next tick applies them on its first tick. */
  readonly pendingActions: readonly Action[];
  readonly status: PlaybackStatus;
  readonly speed: Speed;
  /** The last command's error messages, or null if it succeeded. */
  readonly error: string | null;
}

export type PlaybackAction =
  | { type: "load"; scenario: unknown }
  /** Advance `ticks` ticks (default 1), applying any pending choices on the first. */
  | { type: "tick"; ticks?: number }
  /** Queue a choice for the next tick. Does not advance time. */
  | { type: "choose"; choiceId: string }
  | { type: "play" }
  | { type: "pause" }
  | { type: "setSpeed"; speed: Speed }
  | { type: "reset" };

export const initialPlaybackState: PlaybackState = {
  engine: null,
  scenario: null,
  simState: null,
  history: [],
  events: [],
  choices: [],
  pendingActions: [],
  status: "idle",
  speed: 1,
  error: null,
};

export function playbackReducer(state: PlaybackState, action: PlaybackAction): PlaybackState {
  switch (action.type) {
    case "load":
      return applyEngine(state, { type: "load", scenario: action.scenario });
    case "reset":
      return applyEngine(state, { type: "reset" });
    case "tick": {
      if (state.status === "idle" || state.status === "finished") return state;
      const ticks = action.ticks ?? 1;
      const command: Command =
        state.pendingActions.length === 0
          ? { type: "step", ticks }
          : { type: "step", ticks, actions: [...state.pendingActions] };
      return applyEngine(state, command);
    }
    case "choose":
      if (state.status === "idle" || state.status === "finished") return state;
      // Keep the pending list valid for the step command (a non-empty id, at
      // most MAX_ACTIONS_PER_STEP actions). Pending actions survive an engine
      // error, so one the engine would refuse would block every later step.
      if (action.choiceId === "" || state.pendingActions.length >= MAX_ACTIONS_PER_STEP) return state;
      return { ...state, pendingActions: [...state.pendingActions, { type: "choose", choiceId: action.choiceId }] };
    case "play":
      return state.status === "ready" || state.status === "paused" ? { ...state, status: "playing" } : state;
    case "pause":
      return state.status === "playing" ? { ...state, status: "paused" } : state;
    case "setSpeed":
      return SPEEDS.includes(action.speed) ? { ...state, speed: action.speed } : state;
  }
}

/** Sends one command to the engine and folds the events it returns into the state. */
function applyEngine(state: PlaybackState, command: Command): PlaybackState {
  const { engine, events } = handle(state.engine, command);

  const errors = events.filter((event) => event.type === "error");
  if (errors.length > 0) {
    // handle leaves the engine unchanged when it reports an error. Pending
    // choices are kept too: the error is about the command as a whole (bad
    // ticks, a corrupt state), and a rejected choice is a `rejected` tick
    // event, not an error, so dropping them here would lose the user's
    // decision without telling them. The next successful step applies them.
    const status = state.status === "playing" ? "paused" : state.status;
    return { ...state, status, error: errors.map(describe).join("; ") };
  }

  // Success: the step (if it was one) has applied the pending choices, and
  // load and reset start over, so nothing is pending any more.
  let next: PlaybackState = { ...state, engine, pendingActions: [], error: null };
  for (const event of events) {
    switch (event.type) {
      case "loaded":
        // After load and after reset: start again from tick 0.
        next = {
          ...next,
          scenario: event.scenario,
          simState: event.state,
          choices: event.choices,
          history: [],
          events: [],
          status: "ready",
        };
        break;
      case "ticked":
        next = {
          ...next,
          simState: event.state,
          choices: event.choices,
          history: [...next.history, ...event.metrics],
          events: [...next.events, ...logEntries(event.metrics)],
          // A step by hand from tick 0 counts as started.
          status: next.status === "ready" ? "paused" : next.status,
        };
        break;
      case "finished":
        next = { ...next, status: "finished" };
        break;
    }
  }
  return next;
}

function logEntries(metrics: readonly TickMetrics[]): LogEntry[] {
  return metrics.flatMap((tick) =>
    tick.events.map((event): LogEntry => {
      const entry = { tick: tick.tick, kind: event.kind, text: event.text };
      return event.noEffect === true ? { ...entry, noEffect: true } : entry;
    }),
  );
}

function describe(event: Extract<EngineEvent, { type: "error" }>): string {
  return event.path === undefined ? event.message : `${event.path}: ${event.message}`;
}
