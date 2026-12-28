// Public entry point of the engine: its only public door (ADR 0003). The UI
// and the scenarios module import the engine only through this file, and
// lint enforces it. The UI drives the engine with `handle` (api.ts); nothing
// internal (the core's step, components, choices) is exported.

export {
  handle,
  MAX_ACTIONS_PER_STEP,
  MAX_TICKS_PER_STEP,
  type ChoiceInfo,
  type Command,
  type EngineEvent,
  type EngineState,
  type HandleResult,
  type ScenarioSummary,
} from "./api.ts";
export type { Action } from "./simulation/changes.ts";
export type { EdgeMetrics, NodeMetrics, TickEvent, TickMetrics } from "./simulation/metrics.ts";
export type { SimState } from "./simulation/state.ts";
