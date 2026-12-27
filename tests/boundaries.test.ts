// Proves that the module boundaries from ADR 0003 are enforced:
// - by ESLint (imports between modules, determinism in engine and scenarios),
// - by the TypeScript compiler (no DOM in the engine), and
// - by the layout of src/ (only the three modules).
//
// The snippets below are linted and compiled in memory. Nothing is written
// to disk.

import fs from "node:fs";
import path from "node:path";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "..");

describe("lint boundaries", () => {
  // The snippets are not real files, so type-aware rules cannot run on them.
  // The boundary rules do not need type information.
  const eslint = new ESLint({
    cwd: repoRoot,
    overrideConfig: tseslint.configs.disableTypeChecked,
  });

  interface Reported {
    ruleId: string | null;
    message: string;
  }

  /** Lints `code` as if it lived at `relativePath` and returns what was reported. */
  async function lint(relativePath: string, code: string): Promise<Reported[]> {
    const [result] = await eslint.lintText(code, {
      filePath: path.join(repoRoot, relativePath),
    });
    if (result === undefined) {
      throw new Error(`ESLint returned no result for ${relativePath}`);
    }
    return result.messages.map(({ ruleId, message }) => ({ ruleId, message }));
  }

  /** Asserts that `ruleId` fired with a message containing `text`. */
  function expectReported(reported: Reported[], ruleId: string, text: string): void {
    expect(reported).toContainEqual({ ruleId, message: expect.stringContaining(text) as string });
  }

  const onlyUiImportsUi = "Only ui may import ui (ADR 0003).";
  const onlyUiImportsReact = "Only ui may import React (ADR 0003).";
  const engineNoScenarios = "The engine may not import scenarios (ADR 0003).";
  const engineEntryPointOnly = "Import the engine only through its entry point, e.g. '../engine' (ADR 0003).";
  const engineNoDynamicImport = "The engine may not use dynamic import() (ADR 0003).";
  const literalDynamicImport = "Dynamic import() needs a plain string so the boundaries can be checked (ADR 0003).";
  const noRequire = "Use ES module imports, not require() (ADR 0003).";
  const outsideModules = "Code lives in src/engine, src/scenarios or src/ui (ADR 0003).";
  const useTick = "Must be deterministic (ADR 0002). Use the simulation tick instead.";
  const useSeededRandom = "Must be deterministic (ADR 0002). Use a seeded random source.";
  const noGlobalObject = "Must be deterministic (ADR 0002). Do not reach APIs through the global object.";

  describe("engine", () => {
    const file = "src/engine/example.ts";

    it("rejects importing ui", async () => {
      const reported = await lint(file, `import { App } from "../ui/App";\nexport const app = App;\n`);
      expectReported(reported, "no-restricted-imports", onlyUiImportsUi);
    });

    it("rejects re-exporting ui", async () => {
      const reported = await lint(file, `export * from "../ui";\n`);
      expectReported(reported, "no-restricted-imports", onlyUiImportsUi);
    });

    it("rejects importing scenarios", async () => {
      const reported = await lint(file, `import { scenarios } from "../scenarios";\nexport const all = scenarios;\n`);
      expectReported(reported, "no-restricted-imports", engineNoScenarios);
    });

    it("rejects importing react", async () => {
      const reported = await lint(file, `import { useState } from "react";\nexport const hook = useState;\n`);
      expectReported(reported, "no-restricted-imports", onlyUiImportsReact);
    });

    it.each(["../ui/App", "./queueing"])("rejects dynamic import(%j)", async (specifier) => {
      const reported = await lint(file, `export const mod = import("${specifier}");\n`);
      expectReported(reported, "no-restricted-syntax", engineNoDynamicImport);
    });

    it("rejects require()", async () => {
      const reported = await lint(file, `export const mod: unknown = require("../ui/App");\n`);
      expectReported(reported, "no-restricted-syntax", noRequire);
    });

    it.each([
      ["Math.random()", "no-restricted-properties", useSeededRandom],
      ["Date.now()", "no-restricted-properties", useTick],
      ["new Date()", "no-restricted-globals", useTick],
      ["performance.now()", "no-restricted-properties", useTick],
      ["crypto.randomUUID()", "no-restricted-globals", useSeededRandom],
      ["crypto.getRandomValues(new Uint8Array(4))", "no-restricted-globals", useSeededRandom],
      ["globalThis.Date.now()", "no-restricted-globals", noGlobalObject],
      ["new globalThis.Date()", "no-restricted-globals", noGlobalObject],
      ["globalThis.Math.random()", "no-restricted-globals", noGlobalObject],
      ["self.Math.random()", "no-restricted-globals", noGlobalObject],
      ["window.Math.random()", "no-restricted-globals", noGlobalObject],
      ["global.Math.random()", "no-restricted-globals", noGlobalObject],
    ])("rejects %s", async (expression, ruleId, message) => {
      const reported = await lint(file, `export const value: unknown = ${expression};\n`);
      expectReported(reported, ruleId, message);
    });

    it("allows importing its own entry point and zod (control case)", async () => {
      const reported = await lint(
        file,
        `import { z } from "zod";\nimport { handle } from "./index.ts";\nexport const both = [z, handle];\n`,
      );
      expect(reported).toEqual([]);
    });
  });

  describe("ui", () => {
    const file = "src/ui/Example.ts";

    it("rejects deep-importing engine internals", async () => {
      const reported = await lint(file, `import { step } from "../engine/something-internal";\nexport const run = step;\n`);
      expectReported(reported, "no-restricted-imports", engineEntryPointOnly);
    });

    it("rejects dynamically deep-importing engine internals", async () => {
      const reported = await lint(file, `export const mod = import("../engine/something-internal");\n`);
      expectReported(reported, "no-restricted-syntax", engineEntryPointOnly);
    });

    it("rejects a dynamic import() with a computed path", async () => {
      const reported = await lint(file, `const name = "queueing";\nexport const mod = import(\`../engine/\${name}\`);\n`);
      expectReported(reported, "no-restricted-syntax", literalDynamicImport);
    });

    it("rejects require()", async () => {
      const reported = await lint(file, `export const mod: unknown = require("../engine");\n`);
      expectReported(reported, "no-restricted-syntax", noRequire);
    });

    it.each(["../engine", "../engine/index", "../engine/index.ts"])(
      "allows importing the engine entry point as %s",
      async (specifier) => {
        const reported = await lint(
          file,
          `import { handle } from "${specifier}";\nexport const run = handle;\nexport const lazy = import("${specifier}");\n`,
        );
        expect(reported).toEqual([]);
      },
    );

    it("allows importing scenarios (control case)", async () => {
      const reported = await lint(file, `import { scenarios } from "../scenarios";\nexport const all = scenarios;\n`);
      expect(reported).toEqual([]);
    });
  });

  describe("scenarios", () => {
    const file = "src/scenarios/example.ts";

    it("rejects deep-importing engine internals", async () => {
      const reported = await lint(file, `import { step } from "../engine/something-internal";\nexport const run = step;\n`);
      expectReported(reported, "no-restricted-imports", engineEntryPointOnly);
    });

    it("rejects importing ui", async () => {
      const reported = await lint(file, `import { App } from "../ui/App";\nexport const app = App;\n`);
      expectReported(reported, "no-restricted-imports", onlyUiImportsUi);
    });

    it("rejects importing react", async () => {
      const reported = await lint(file, `import { useState } from "react";\nexport const hook = useState;\n`);
      expectReported(reported, "no-restricted-imports", onlyUiImportsReact);
    });

    it.each([
      ["../engine/something-internal", engineEntryPointOnly],
      ["../ui/App", onlyUiImportsUi],
      ["react", onlyUiImportsReact],
    ])("rejects dynamic import(%j)", async (specifier, message) => {
      const reported = await lint(file, `export const mod = import("${specifier}");\n`);
      expectReported(reported, "no-restricted-syntax", message);
    });

    it("rejects require()", async () => {
      const reported = await lint(file, `export const mod: unknown = require("../engine");\n`);
      expectReported(reported, "no-restricted-syntax", noRequire);
    });

    it.each([
      ["Math.random()", "no-restricted-properties", useSeededRandom],
      ["Date.now()", "no-restricted-properties", useTick],
      ["new Date()", "no-restricted-globals", useTick],
      ["globalThis.Math.random()", "no-restricted-globals", noGlobalObject],
    ])("rejects %s", async (expression, ruleId, message) => {
      const reported = await lint(file, `export const value: unknown = ${expression};\n`);
      expectReported(reported, ruleId, message);
    });

    it("allows importing the engine entry point (control case)", async () => {
      const reported = await lint(file, `import { handle } from "../engine";\nexport const run = handle;\n`);
      expect(reported).toEqual([]);
    });
  });

  describe("scripts", () => {
    const file = "scripts/example.ts";
    const scriptsBlackBox = "The screenshot script is black-box: drive the page, do not import the app's code.";

    it.each(["../src/ui/App", "../src/engine"])("rejects importing %s", async (specifier) => {
      const reported = await lint(file, `import { value } from "${specifier}";\nexport const used = value;\n`);
      expectReported(reported, "no-restricted-imports", scriptsBlackBox);
    });

    it("rejects dynamically importing the app's code", async () => {
      const reported = await lint(file, `export const mod = import("../src/ui/App");\n`);
      expectReported(reported, "no-restricted-syntax", scriptsBlackBox);
    });

    it("allows importing the browser tests' helpers (control case)", async () => {
      const reported = await lint(file, `import { diagram } from "../e2e/helpers.ts";\nexport const find = diagram;\n`);
      expect(reported).toEqual([]);
    });
  });

  describe("e2e", () => {
    const file = "e2e/example.spec.ts";
    const e2eBlackBox = "Browser tests are black-box: drive the page, do not import the app's code.";

    it.each(["../src/ui/App", "../vite.config"])("rejects importing %s", async (specifier) => {
      const reported = await lint(file, `import { value } from "${specifier}";\nexport const used = value;\n`);
      expectReported(reported, "no-restricted-imports", e2eBlackBox);
    });

    it("rejects dynamically importing the app's code", async () => {
      const reported = await lint(file, `export const mod = import("../src/ui/App");\n`);
      expectReported(reported, "no-restricted-syntax", e2eBlackBox);
    });

    it("allows importing its own helpers (control case)", async () => {
      const reported = await lint(file, `import { diagram } from "./helpers.ts";\nexport const find = diagram;\n`);
      expect(reported).toEqual([]);
    });
  });

  describe("outside the modules", () => {
    it.each(["src/example.ts", "src/shared/example.ts"])("rejects code in %s", async (file) => {
      const reported = await lint(file, `export const value = 1;\n`);
      expectReported(reported, "no-restricted-syntax", outsideModules);
    });
  });
});

describe("source layout", () => {
  it("has only the engine, scenarios and ui modules in src/ (ADR 0003)", () => {
    // Dotfiles such as .DS_Store are ignored.
    const entries = fs
      .readdirSync(path.join(repoRoot, "src"), { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
      .sort();
    expect(entries).toEqual(["engine/", "scenarios/", "ui/"]);
  });
});

describe("compiler boundaries", () => {
  /** Type-checks `code` as an engine source file with the engine's compiler options. */
  function engineDiagnostics(code: string): readonly ts.Diagnostic[] {
    const configPath = path.join(repoRoot, "tsconfig.engine.json");
    const configFile = ts.readConfigFile(configPath, (file) => ts.sys.readFile(file));
    if (configFile.error !== undefined) {
      throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
    }
    const { options } = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);

    // Serve the snippet from memory; everything else (the lib files) comes from disk.
    // TypeScript reports file names with forward slashes, also on Windows,
    // so both sides of the comparison are normalised.
    const toPosix = (fileName: string): string => fileName.replaceAll("\\", "/");
    const virtualFile = toPosix(path.join(repoRoot, "src/engine/__boundary-check__.ts"));
    const isVirtualFile = (fileName: string): boolean => toPosix(fileName) === virtualFile;
    const host = ts.createCompilerHost(options);
    const readFromDisk = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, ...rest) =>
      isVirtualFile(fileName)
        ? ts.createSourceFile(fileName, code, languageVersion)
        : readFromDisk(fileName, languageVersion, ...rest);
    const fileExistsOnDisk = host.fileExists.bind(host);
    host.fileExists = (fileName) => isVirtualFile(fileName) || fileExistsOnDisk(fileName);

    const program = ts.createProgram({ rootNames: [virtualFile], options, host });
    return ts.getPreEmitDiagnostics(program);
  }

  function messages(diagnostics: readonly ts.Diagnostic[]): string[] {
    return diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  }

  it("accepts plain engine code (control case)", () => {
    expect(messages(engineDiagnostics(`export const total: number = [1, 2].length;\n`))).toEqual([]);
  });

  it("rejects document in the engine", () => {
    const result = messages(engineDiagnostics(`export const title = document.title;\n`));
    expect(result).toEqual([expect.stringContaining("Cannot find name 'document'")]);
  });

  it("rejects window in the engine", () => {
    const result = messages(engineDiagnostics(`export const width = window.innerWidth;\n`));
    expect(result).toEqual([expect.stringContaining("Cannot find name 'window'")]);
  });
});
