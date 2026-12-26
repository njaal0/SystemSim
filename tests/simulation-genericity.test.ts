// The simulation core must never refer to a specific component type
// (ADR 0003): it talks to components only through the registry and the
// component contract. This test reads the core's source files and checks
// that no registered type name appears in them as a string literal, and that
// they import nothing from the components folder beyond the registry, the
// contract (types.ts) and the rate helpers.
//
// It also allowlists every relative import: the core may import its own
// files, those three component files and the scenario module, and nothing
// else. In particular not the choices module, which names component types:
// choices are injected into `step` (src/engine/session.ts binds them).

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { componentTypeNames } from "../src/engine/components/registry.ts";

const simulationDir = path.resolve(import.meta.dirname, "../src/engine/simulation");

const sourceFiles = fs
  .readdirSync(simulationDir)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .sort();

/** The only files in src/engine/components that the core may import. */
const ALLOWED_COMPONENT_IMPORTS = ["registry.ts", "types.ts", "rates.ts"];

/** The files a source imports from ../components/, e.g. ["registry.ts"]. */
function componentImports(source: string): string[] {
  return [...source.matchAll(/["'`]\.\.\/components\/([^"'`]+)["'`]/g)].map((match) => match[1] ?? "");
}

/**
 * Every relative path string in the source, e.g. ["./state.ts",
 * "../components/registry.ts"]. Scanning all string literals rather than
 * parsing import statements catches every import form: `import … from`,
 * `export … from`, bare imports, multi-line imports with comments, and
 * type-only `import("…")` types. The core has no other strings that start
 * with "./" or "../", so this gives no false positives. Package imports such
 * as "zod" are not relative and not returned.
 */
function relativeImports(source: string): string[] {
  return [...source.matchAll(/["'`](\.{1,2}\/[^"'`\n]+)["'`]/g)].map((match) => match[1] ?? "");
}

/**
 * Whether the core may import this relative specifier. Resolved first, so
 * "./../choices/registry.ts" counts as the choices module, not as "./".
 */
function isAllowedImport(specifier: string): boolean {
  // Relative to src/engine: "simulation/state.ts", "components/registry.ts", ...
  const target = path.posix.normalize(path.posix.join("simulation", specifier));
  return (
    target.startsWith("simulation/") ||
    ALLOWED_COMPONENT_IMPORTS.some((file) => target === `components/${file}`) ||
    target.startsWith("scenario/")
  );
}

describe("simulation core genericity", () => {
  it("has source files to check, and component types to check for", () => {
    expect(sourceFiles).toContain("step.ts");
    expect(componentTypeNames().length).toBeGreaterThan(0);
    // The import check below really finds imports.
    const step = fs.readFileSync(path.join(simulationDir, "step.ts"), "utf8");
    expect(componentImports(step)).toContain("registry.ts");
    expect(relativeImports(step)).toContain("./changes.ts");
  });

  it.each(sourceFiles)("%s names no component type in a string literal", (file) => {
    const source = fs.readFileSync(path.join(simulationDir, file), "utf8");
    for (const type of componentTypeNames()) {
      for (const quote of ['"', "'", "`"]) {
        expect(source, `${file} contains ${quote}${type}${quote}`).not.toContain(`${quote}${type}${quote}`);
      }
    }
  });

  it.each(sourceFiles)("%s imports only the registry, the contract and the rate helpers from components", (file) => {
    const source = fs.readFileSync(path.join(simulationDir, file), "utf8");
    // Any module specifier pointing into ../components/, in an import or export.
    const imported = componentImports(source);
    for (const target of imported) {
      expect(ALLOWED_COMPONENT_IMPORTS, `${file} imports ../components/${target}`).toContain(target);
    }
  });

  it("the import allowlist sees imports and re-exports, and flags the choices registry", () => {
    const sample = [
      'import { getChoice } from "../choices/registry.ts";',
      'import type { Rates } from "../components/types.ts";',
      'export { thing } from "./thing.ts";',
      "import {\n  a,\n  b,\n} from '../scenario/errors.ts';",
      'import { z } from "zod";',
      'type C = import("../choices/types.ts").Choice;',
      "let x: typeof import('../components/database.ts');",
      "import {\n  a, // don't\n  b; c\n} from \"../session.ts\";",
    ].join("\n");
    expect(relativeImports(sample)).toEqual([
      "../choices/registry.ts",
      "../components/types.ts",
      "./thing.ts",
      "../scenario/errors.ts",
      "../choices/types.ts",
      "../components/database.ts",
      "../session.ts",
    ]);
    expect(relativeImports(sample).filter((s) => !isAllowedImport(s))).toEqual([
      "../choices/registry.ts",
      "../choices/types.ts",
      "../components/database.ts",
      "../session.ts",
    ]);
    expect(isAllowedImport("./../choices/registry.ts")).toBe(false);
    expect(isAllowedImport("../components/database.ts")).toBe(false);
    expect(isAllowedImport("../session.ts")).toBe(false);
  });

  it.each(sourceFiles)("%s imports only its own files, the allowed component files and the scenario module", (file) => {
    const source = fs.readFileSync(path.join(simulationDir, file), "utf8");
    for (const specifier of relativeImports(source)) {
      expect(isAllowedImport(specifier), `${file} imports ${specifier}`).toBe(true);
    }
  });
});
