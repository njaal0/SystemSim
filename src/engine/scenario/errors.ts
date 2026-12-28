// Readable error reports for scenarios, configs and operations.

import type { core } from "zod";

/** One problem with a scenario, a node's config or an operation, e.g. `{ path: "architecture.edges[1].to", message: 'unknown node "dbx"' }`. */
export interface ScenarioError {
  /** Where in the input the problem is, in dot and bracket notation. Empty for the whole input. */
  path: string;
  message: string;
}

/** Turns `["architecture", "edges", 1, "to"]` into `"architecture.edges[1].to"`. */
export function formatPath(path: ReadonlyArray<PropertyKey>): string {
  let result = "";
  for (const key of path) {
    if (typeof key === "number") {
      result += `[${key}]`;
    } else {
      const name = String(key);
      result += result === "" ? name : `.${name}`;
    }
  }
  return result;
}

/** Appends a relative path: "a" + "b[0]" gives "a.b[0]", "a" + "[0]" gives "a[0]", "" + "b" gives "b". */
function joinPath(prefix: string, path: string): string {
  if (path === "") return prefix;
  if (prefix === "") return path;
  return path.startsWith("[") ? prefix + path : `${prefix}.${path}`;
}

/** The same errors, seen from outside: every path starts with `prefix`. */
export function prefixErrors(prefix: string, errors: readonly ScenarioError[]): ScenarioError[] {
  return errors.map(({ path, message }) => ({ path: joinPath(prefix, path), message }));
}

/**
 * Turns one zod issue into our error format. An unknown key is reported at
 * the key itself (`titel: unknown field`) rather than at its parent object,
 * so the path points straight at the typo.
 */
export function issueToErrors(issue: core.$ZodIssue): ScenarioError[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => ({ path: formatPath([...issue.path, key]), message: "unknown field" }));
  }
  return [{ path: formatPath(issue.path), message: issue.message }];
}

/** One-line form for logs and the UI: `architecture.edges[1].to: unknown node "dbx"`. */
export function formatScenarioError(error: ScenarioError): string {
  return error.path === "" ? error.message : `${error.path}: ${error.message}`;
}

/**
 * Describes a caught value for an error message. A plain Error gives just its
 * message, e.g. `boom`; any other kind keeps its name in front, e.g.
 * `TypeError: x is not a function`, since that says it was a bug rather than
 * a reported problem. Never throws, even for thrown values whose `toString`,
 * `name` or `message` throw, so it is safe to use inside the catch blocks
 * that keep loading from throwing.
 */
export function describeError(e: unknown): string {
  try {
    if (e instanceof Error) {
      const name = String(e.name);
      const message = String(e.message);
      return name === "Error" ? message : `${name}: ${message}`;
    }
    return typeof e === "string" ? e : `a thrown value of type ${typeof e}`;
  } catch {
    return "unknown error";
  }
}
