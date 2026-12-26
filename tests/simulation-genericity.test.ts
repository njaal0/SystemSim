// The simulation core must never refer to a specific component type
// (ADR 0003): it talks to components only through the registry and the
// component contract. This test reads the core's source files and checks
// that no registered type name appears in them as a string literal, and that
// they import nothing from the components folder beyond the registry, the
// contract (types.ts) and the rate helpers.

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

describe("simulation core genericity", () => {
  it("has source files to check, and component types to check for", () => {
    expect(sourceFiles).toContain("step.ts");
    expect(componentTypeNames().length).toBeGreaterThan(0);
    // The import check below really finds imports.
    expect(componentImports(fs.readFileSync(path.join(simulationDir, "step.ts"), "utf8"))).toContain("registry.ts");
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
});
