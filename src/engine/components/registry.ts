// The one place where component types are registered (ADR 0003).
//
// Adding a component type means writing its module and adding one line to
// REGISTRY below. The simulation core looks types up here by name and never
// refers to a specific type.

import type { core } from "zod";

import { describeError, formatPath } from "../scenario/errors.ts";
import { appServer } from "./appServer.ts";
import { cache } from "./cache.ts";
import { database } from "./database.ts";
import { loadBalancer } from "./loadBalancer.ts";
import { readReplica } from "./readReplica.ts";
import type { ComponentStepInput, ComponentStepResult, ComponentType } from "./types.ts";

/**
 * A component type with its Config and State types erased to `unknown`.
 *
 * The registry holds many types with different Config and State, so it
 * cannot keep their exact types. The core passes values around without
 * looking inside them; only the component itself reads them.
 */
export interface AnyComponentType {
  readonly type: string;
  readonly label: string;
  /** Validates a raw config. Prefer `parseComponentConfig`, which never throws. */
  readonly configSchema: ComponentType<unknown, unknown>["configSchema"];
  initialState(config: unknown): unknown;
  step(input: ComponentStepInput<unknown, unknown>): ComponentStepResult<unknown>;
  monthlyCostUsd(config: unknown): number;
}

/**
 * Erases the Config and State types of a component type.
 *
 * The casts below are the only ones in the registry, and they rely on one
 * rule the core must keep: a config passed to a type was produced by THAT
 * type's `configSchema` (through `parseComponentConfig`), and a state was
 * produced by THAT type's `initialState` or `step`. A state may also come
 * from a JSON round trip (a saved or shared run) produced by the same engine
 * version. As a last line of defence, components read the numbers in their
 * state defensively, so a damaged value (NaN, negative, missing) gives finite
 * outputs instead of spreading NaN through the simulation.
 */
function erase<Config, State>(component: ComponentType<Config, State>): AnyComponentType {
  return {
    type: component.type,
    label: component.label,
    configSchema: component.configSchema,
    initialState: (config) => component.initialState(config as Config),
    step: (input) =>
      component.step({ ...input, config: input.config as Config, state: input.state as State }),
    monthlyCostUsd: (config) => component.monthlyCostUsd(config as Config),
  };
}

/** Every component type, by name. Add new types here. */
const REGISTRY: Readonly<Record<string, AnyComponentType>> = Object.freeze({
  [loadBalancer.type]: erase(loadBalancer),
  [appServer.type]: erase(appServer),
  [cache.type]: erase(cache),
  [database.type]: erase(database),
  [readReplica.type]: erase(readReplica),
});

/** Names of all registered types, e.g. ["loadBalancer", "appServer", ...]. */
export function componentTypeNames(): string[] {
  return Object.keys(REGISTRY);
}

/**
 * The component type with this name, or undefined if there is none.
 * Uses an own-property check, so names such as "toString" or "__proto__" are
 * unknown rather than reaching the object prototype.
 */
export function getComponentType(type: string): AnyComponentType | undefined {
  return Object.hasOwn(REGISTRY, type) ? REGISTRY[type] : undefined;
}

/** One problem with a node config, e.g. `{ path: "serviceTimeMs.read", message: "..." }`. */
export interface ComponentConfigError {
  /** Where in the config the problem is, in dot and bracket notation. Empty for the whole config. */
  path: string;
  message: string;
}

export type ParseComponentConfigResult =
  | { ok: true; config: unknown }
  | { ok: false; errors: ComponentConfigError[] };

/**
 * Validates a raw node config against its type's schema and fills in
 * defaults. Never throws: an unknown type or an invalid config comes back as
 * errors with paths relative to the config.
 */
export function parseComponentConfig(type: string, rawConfig: unknown): ParseComponentConfigResult {
  const component = getComponentType(type);
  if (component === undefined) {
    return { ok: false, errors: [{ path: "", message: `unknown component type "${type}"` }] };
  }

  // The config is untrusted and may contain getters or proxies that throw.
  try {
    const parsed = component.configSchema.safeParse(rawConfig);
    if (!parsed.success) {
      return { ok: false, errors: parsed.error.issues.flatMap(toConfigErrors) };
    }
    return { ok: true, config: parsed.data };
  } catch (e) {
    return { ok: false, errors: [{ path: "", message: "could not read config: " + describeError(e) }] };
  }
}

/** Reports an unknown key at the key itself, so the path points at the typo. */
function toConfigErrors(issue: core.$ZodIssue): ComponentConfigError[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => ({ path: formatPath([...issue.path, key]), message: "unknown field" }));
  }
  return [{ path: formatPath(issue.path), message: issue.message }];
}
