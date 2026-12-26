// Public API of the scenario module. The engine entry point re-exports from
// here; other modules should not import these files directly (ADR 0003).

export { formatScenarioError, type ScenarioError } from "./errors.ts";
export { loadScenario, type LoadScenarioResult } from "./load.ts";
// migrateToCurrent and the migrations table are internal: loadScenario is the
// only way in. Tests import them from ./migrate.ts directly.
export { CURRENT_FORMAT_VERSION } from "./migrate.ts";
export {
  EdgeSpecSchema,
  HealthSchema,
  MAX_EDGE_RETRIES,
  NodeSpecSchema,
  OperationSchema,
  type EdgeSpec,
  type Health,
  type NodeSpec,
  type Operation,
} from "./operation.ts";
export {
  ScenarioSchema,
  type Architecture,
  type Incident,
  type Load,
  type Scenario,
  type ScenarioApp,
  type Timeline,
  type UserPattern,
} from "./schema.ts";
