// The simulation state (ADR 0003): everything needed to run the next tick.
//
// It is plain JSON data (no classes, Maps or functions), so it survives
// JSON.stringify and JSON.parse, and a run can be saved, shared and resumed.
// `step` never changes a state; it returns a new one.

import type { ComponentHealth, Rates } from "../components/types.ts";
import type { RequestClass } from "../scenario/operation.ts";
import type { Incident, Load } from "../scenario/schema.ts";

/** One node of the architecture and its component's state. */
export interface NodeState {
  readonly id: string;
  /** Component type name, looked up in the component registry. */
  readonly type: string;
  /** The node's config, already validated (and given defaults) by its type's schema. */
  readonly config: unknown;
  /** The component's own state, as returned by its `initialState` or `step`. */
  readonly state: unknown;
  readonly health: ComponentHealth;
}

/** A connection between two nodes, with its retries still on their way. */
export interface EdgeState {
  readonly from: string;
  readonly to: string;
  /** Extra attempts `from` makes when `to` fails a request (0 to 5). */
  readonly retries: number;
  /**
   * The request classes the edge carries, e.g. `["read"]` for a read
   * replica. Absent means every class (scenario/edgeClasses.ts).
   */
  readonly classes?: readonly RequestClass[];
  /**
   * Retries that reach `to` in the next tick, by attempt: index k holds the
   * rate of attempt k + 1 (attempt 0 is the first try). Always `retries`
   * long, so empty for an edge without retries. See retries.ts.
   */
  readonly retriesInFlight: readonly Rates[];
}

export interface SimState {
  /** The tick that the next `step` simulates, starting at 0. */
  readonly tick: number;

  // --- From the scenario ---
  /** Length of the run; the load patterns are defined over ticks 0 to durationTicks − 1. */
  readonly durationTicks: number;
  /** Seconds per tick. Always 1 (ADR 0002 item 11). */
  readonly tickSeconds: number;
  readonly load: Load;
  /** Id of the node where user traffic enters. */
  readonly entry: string;
  /**
   * The scenario's incidents, in file order. `step` applies each one at the
   * start of the tick equal to its `atTick` (see step.ts).
   */
  readonly incidents: readonly Incident[];
  /** Ids of the choices the user may make in this scenario, looked up through `step`'s ChoiceLookup. */
  readonly availableChoices: readonly string[];

  // --- The system ---
  /** Every node, in the order the scenario declares them. */
  readonly nodes: readonly NodeState[];
  /**
   * Every edge. The evaluation order is not stored: `step` derives it from
   * `nodes` and `edges` each tick (graph.ts), so it cannot go stale.
   */
  readonly edges: readonly EdgeState[];

  // --- Controls ---
  /** Multiplies the offered load; 1 is the scenario's own load. Set by the setTraffic action, 0 to 10. */
  readonly trafficMultiplier: number;
  /** Ids of the choices made so far, in order (a choice may appear more than once). */
  readonly appliedChoices: readonly string[];
}
