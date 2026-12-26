// Public API of the simulation core. The engine entry point will re-export
// from here; other modules should not import these files directly (ADR 0003).

export {
  ActionSchema,
  MAX_TRAFFIC_MULTIPLIER,
  type Action,
  type ChoiceLookup,
  type ChoiceRecipe,
} from "./changes.ts";
export { createSimulation, type CreateSimulationResult } from "./create.ts";
export { topologicalOrder } from "./graph.ts";
export { offeredLoad, usersAt } from "./load.ts";
export type { NodeMetrics, PathMetrics, TickEvent, TickMetrics } from "./metrics.ts";
export {
  applyOperation,
  applyOperations,
  describeOperationErrors,
  type ApplyOperationResult,
  type OperationError,
} from "./operations.ts";
export type { EdgeState, NodeState, SimState } from "./state.ts";
export { step, type StepResult } from "./step.ts";
