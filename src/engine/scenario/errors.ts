// Readable error reports for scenario loading.

/** One problem with a scenario, e.g. `{ path: "architecture.edges[1].to", message: 'unknown node "dbx"' }`. */
export interface ScenarioError {
  /** Where the problem is, in dot and bracket notation. Empty for the whole input. */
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

/** One-line form for logs and the UI: `architecture.edges[1].to: unknown node "dbx"`. */
export function formatScenarioError(error: ScenarioError): string {
  return error.path === "" ? error.message : `${error.path}: ${error.message}`;
}
