// The changes made at the start of a tick, before the flow (step.ts):
//
//   1. incidents due this tick, in file order;
//   2. the user's actions, in the order given.
//
// Each incident and each choice is a list of operations, applied all or
// nothing (operations.ts). Nothing here throws for a bad incident, choice or
// action: it is skipped, the state stays as it was, and a "rejected" event
// says why.
//
// Choices are injected (ADR 0003). A choice knows component types ("add an
// app server"), and the core must not, so the core never imports the choices
// registry. `step` is given a ChoiceLookup instead; src/engine/session.ts
// binds the real registry.
//
// Incidents and choices. A scenario's incidents are checked at load time
// against the scenario as written, without the user's choices, which are not
// known yet. So an incident can conflict with an earlier choice (say, it
// removes app -> db after the user put a cache on that edge). It is then
// rejected here, at run time, with a "rejected" event.
//
// An incident can also find its work already done: Cold cache brings the
// crashed cache back at tick 120, but the visitor may have restarted it
// already. When an incident's operations leave every node (health, config,
// component state) and every edge (retries, classes, retries in flight)
// exactly as they were, its event gets `noEffect: true`, so the event log
// can say that nothing changed instead of repeating the incident as news.
// The check compares plain data only, so it never names a component type.

import { z } from "zod";

import { addRates, totalRate, ZERO_RATES } from "../components/rates.ts";
import type { Rates } from "../components/types.ts";
import { formatPath } from "../scenario/errors.ts";
import type { Operation } from "../scenario/operation.ts";
import type { TickEvent } from "./metrics.ts";
import { applyOperations, describeOperationErrors } from "./operations.ts";
import type { SimState } from "./state.ts";

/**
 * Something the user does, passed to `step` with the tick it happens in.
 * Actions come from outside (the UI, a saved session), so each one is
 * checked against this schema before it is applied.
 */
export const ActionSchema = z.discriminatedUnion("type", [
  /** Make a choice from the scenario's `availableChoices`, e.g. "addCache". */
  z.strictObject({ type: z.literal("choose"), choiceId: z.string().min(1) }),
  /** Set the traffic multiplier (1 is the scenario's own load). Must be a finite number. */
  z.strictObject({ type: z.literal("setTraffic"), multiplier: z.number() }),
]);

export type Action = Readonly<z.infer<typeof ActionSchema>>;

const ACTION_TYPES: readonly unknown[] = ActionSchema.options.map((option) => option.shape.type.value);

/** What the core needs from a choice. The choices module's Choice extends it. */
export interface ChoiceRecipe {
  /** Short name for the event log, e.g. "Add a cache". */
  readonly label: string;
  /** Effects the engine does not measure, emitted as "note" events. */
  readonly notes: readonly string[];
  /** Whether the choice can be made in this state (e.g. there is no cache yet). */
  isAvailable(state: SimState): boolean;
  /**
   * The operations that make the change, applied in order and all or
   * nothing. Only meaningful when `isAvailable(state)` is true; otherwise
   * may return an empty list.
   */
  operations(state: SimState): Operation[];
}

/** Finds a choice by id; undefined if there is no such choice. */
export type ChoiceLookup = (id: string) => ChoiceRecipe | undefined;

/** The highest traffic multiplier. 10× the scenario's load is plenty to break any shipped system. */
export const MAX_TRAFFIC_MULTIPLIER = 10;

/**
 * Lost retries below this many a second get no note: they would print as
 * "0.0". The queueing maths leaves a tiny retry rate (e.g. 1e-84) even on a
 * healthy edge. They still count as failures.
 */
const MIN_NOTED_LOST_RPS = 0.05;

/** The state after the changes, what they cost in lost retries, and what happened. */
export interface Changes {
  readonly state: SimState;
  /** Retries in flight on edges that were removed; step.ts counts them as user-facing failures. */
  readonly lostRetries: Rates;
  readonly events: readonly TickEvent[];
}

/** Applies the incidents due at `state.tick`, then `actions`, in order. */
export function applyChanges(state: SimState, actions: readonly Action[], choices: ChoiceLookup): Changes {
  let current = state;
  let lostRetries = ZERO_RATES;
  const events: TickEvent[] = [];

  const apply = (change: Changes): void => {
    current = change.state;
    lostRetries = addRates(lostRetries, change.lostRetries);
    events.push(...change.events);
  };

  for (const incident of state.incidents) {
    if (incident.atTick !== state.tick) continue;
    const result = applyOperations(current, incident.operations);
    // The incident event comes first, even if its operations are rejected:
    // the incident did happen, and the rejection that follows explains it.
    if (result.ok) {
      const event: TickEvent = sameGraph(current, result.state)
        ? { kind: "incident", text: incident.label, noEffect: true }
        : { kind: "incident", text: incident.label };
      events.push(event);
      apply({ state: result.state, lostRetries: result.lostRetries, events: [] });
    } else {
      events.push({ kind: "incident", text: incident.label });
      const why = describeOperationErrors(result.errors);
      apply(unchanged(current, `Incident "${incident.label}" could not be applied: ${why}`));
    }
  }

  for (const action of actions) {
    apply(applyAction(current, action, choices));
  }
  return { state: current, lostRetries, events };
}

/** Checks the action against ActionSchema, then applies it. A malformed or unknown action is rejected. */
function applyAction(state: SimState, action: unknown, choices: ChoiceLookup): Changes {
  const parsed = ActionSchema.safeParse(action);
  if (!parsed.success) {
    const why = describeOperationErrors(
      parsed.error.issues.map((issue) => ({ path: formatPath(issue.path), message: issue.message })),
    );
    const type = typeof action === "object" && action !== null && "type" in action ? action.type : undefined;
    const reason = ACTION_TYPES.includes(type) ? `Invalid "${String(type)}" action: ${why}` : `Unknown action: ${why}`;
    return unchanged(state, reason);
  }
  const valid = parsed.data;
  switch (valid.type) {
    case "choose":
      return choose(state, valid.choiceId, choices);
    case "setTraffic":
      return setTraffic(state, valid.multiplier);
  }
}

/**
 * Makes a choice. Rejected, with the state unchanged, if the scenario does
 * not offer it, no such choice is registered, it is not available right now
 * (e.g. a second cache), or its operations are rejected. On success, records
 * it in `appliedChoices` and emits its label, then one "note" per note. If
 * the choice removed an edge with retries in flight, a last note says how
 * many requests that failed (unless it is next to none, MIN_NOTED_LOST_RPS).
 */
function choose(state: SimState, choiceId: string, choices: ChoiceLookup): Changes {
  if (!state.availableChoices.includes(choiceId)) {
    return unchanged(state, `The choice "${choiceId}" is not offered in this scenario`);
  }
  const choice = choices(choiceId);
  if (choice === undefined) {
    return unchanged(state, `There is no choice "${choiceId}"`);
  }
  if (!choice.isAvailable(state)) {
    return unchanged(state, `"${choice.label}" is not available right now`);
  }
  const result = applyOperations(state, choice.operations(state));
  if (!result.ok) {
    return unchanged(state, `"${choice.label}" could not be applied: ${describeOperationErrors(result.errors)}`);
  }
  const lost = totalRate(result.lostRetries);
  const lostNote: TickEvent[] = lost >= MIN_NOTED_LOST_RPS ? [{ kind: "note", text: lostRetriesNote(lost) }] : [];
  return {
    state: { ...result.state, appliedChoices: [...state.appliedChoices, choiceId] },
    lostRetries: result.lostRetries,
    events: [
      { kind: "choice", text: choice.label },
      ...choice.notes.map((text): TickEvent => ({ kind: "note", text })),
      ...lostNote,
    ],
  };
}

/**
 * Sets the traffic multiplier, clamped to [0, MAX_TRAFFIC_MULTIPLIER]: below
 * 0 means no traffic, and a cap keeps a slider or a typo from asking for
 * absurd loads. NaN and infinities never get here: ActionSchema rejects them.
 */
function setTraffic(state: SimState, multiplier: number): Changes {
  const clamped = Math.min(MAX_TRAFFIC_MULTIPLIER, Math.max(0, multiplier));
  return { state: { ...state, trafficMultiplier: clamped }, lostRetries: ZERO_RATES, events: [] };
}

/** Explains the extra failures when a choice cut off retries in flight. */
function lostRetriesNote(lostRps: number): string {
  return (
    `${lostRps.toFixed(1)} requests per second that were waiting to be retried failed, ` +
    "because this change cancelled their retries."
  );
}

/**
 * Whether two states have exactly the same nodes and edges: the same ids,
 * types, health, configs and component states, in the same order, and the
 * same edges with the same retries, classes and retries in flight.
 */
function sameGraph(a: SimState, b: SimState): boolean {
  return sameJson(a.nodes, b.nodes) && sameJson(a.edges, b.edges);
}

/**
 * Deep equality for plain JSON data (the state is plain JSON, see state.ts).
 * Object key order does not matter, and a key whose value is undefined
 * counts as absent, as it would after JSON.stringify.
 */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  }
  const entriesA = definedEntries(a);
  const entriesB = new Map(definedEntries(b));
  return entriesA.length === entriesB.size && entriesA.every(([key, value]) => entriesB.has(key) && sameJson(value, entriesB.get(key)));
}

function definedEntries(object: object): Array<[string, unknown]> {
  return Object.entries(object).filter(([, value]) => value !== undefined);
}

function rejected(text: string): TickEvent {
  return { kind: "rejected", text };
}

/** No change, and a "rejected" event saying why. */
function unchanged(state: SimState, reason: string): Changes {
  return { state, lostRetries: ZERO_RATES, events: [rejected(reason)] };
}
