// Scenario format migrations (docs/design/engine-interfaces.md, section 1).
//
// `migrations[n]` upgrades a scenario from format n to format n + 1. When a
// scenario is loaded, every migration from its version up to
// CURRENT_FORMAT_VERSION is applied in order, and only then is the result
// validated against the current schema.

import { describeError, type ScenarioError } from "./errors.ts";

export const CURRENT_FORMAT_VERSION = 1;

/** Upgrades raw scenario data by one format version. Must not mutate its input. */
export type Migration = (scenario: Record<string, unknown>) => Record<string, unknown>;

/**
 * Empty while version 1 is the only format. When version 2 arrives, add
 * `1: (v1) => ({ ...v1, formatVersion: 2, ... })` and bump
 * CURRENT_FORMAT_VERSION.
 */
export const migrations: Readonly<Record<number, Migration>> = {};

export type MigrationResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; errors: ScenarioError[] };

function fail(path: string, message: string): MigrationResult {
  return { ok: false, errors: [{ path, message }] };
}

/**
 * True only for plain objects, i.e. what JSON.parse produces for `{...}`.
 * Arrays, Dates, Maps and class instances are rejected.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Shows a bad value in an error message, e.g. `1.5`, `"1"`, `1n` or
 * `an object`. Never throws: unlike JSON.stringify it handles BigInt, and
 * unlike String() it never calls a value's own toString.
 */
function describeValue(value: unknown): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "bigint":
      return `${String(value)}n`;
    case "number":
    case "boolean":
      return String(value);
    default:
      return value === null ? "null" : `a value of type ${typeof value}`;
  }
}

/**
 * Brings raw scenario data up to `current`. It does not validate anything
 * except `formatVersion` itself; the caller validates the result. Returns an
 * error instead of throwing when the input is bad or a migration fails.
 *
 * `table` and `current` default to the real ones; tests pass their own.
 */
export function migrateToCurrent(
  input: unknown,
  table: Readonly<Record<number, Migration>> = migrations,
  current: number = CURRENT_FORMAT_VERSION,
): MigrationResult {
  if (!isRecord(input)) {
    return fail("", "scenario must be a JSON object");
  }

  const version = input["formatVersion"];
  if (version === undefined) {
    return fail("formatVersion", "missing format version");
  }
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return fail("formatVersion", `format version must be a positive integer, got ${describeValue(version)}`);
  }
  if (version > current) {
    return fail("formatVersion", `format version ${version} is newer than this engine supports (${current})`);
  }

  let data = input;
  for (let from = version; from < current; from++) {
    const migration = table[from];
    if (migration === undefined) {
      return fail("formatVersion", `no migration from format version ${from} to ${from + 1}`);
    }
    try {
      data = migration(data);
    } catch (e) {
      return fail("", `migration from format ${from} to ${from + 1} failed: ${describeError(e)}`);
    }
  }
  return { ok: true, data };
}
