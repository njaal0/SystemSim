// Public API of the simulation core. The engine entry point will re-export
// from here; other modules should not import these files directly (ADR 0003).

export { createSimulation, type CreateSimulationResult } from "./create.ts";
export { topologicalOrder } from "./graph.ts";
export { offeredLoad, usersAt } from "./load.ts";
export type { NodeMetrics, TickMetrics } from "./metrics.ts";
export type { EdgeState, NodeState, SimState } from "./state.ts";
export { step, type StepResult } from "./step.ts";
