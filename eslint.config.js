import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

// Module boundaries (ADR 0003). Allowed: ui -> engine, ui -> scenarios,
// scenarios -> engine. Nothing else.
//
// The patterns are regular expressions matched against the import string
// exactly as written, so they cover relative paths such as "../ui/App".
// Each pattern is used twice: for static imports (no-restricted-imports) and
// for dynamic import() (no-restricted-syntax), which the first rule ignores.

/** Any import of the ui module, e.g. "../ui" or "../ui/App". */
const importsUi = {
  regex: String.raw`(^|/)ui(/|$)`,
  message: "Only ui may import ui (ADR 0003).",
};

/** Any import of the scenarios module. */
const importsScenarios = {
  regex: String.raw`(^|/)scenarios(/|$)`,
  message: "The engine may not import scenarios (ADR 0003).",
};

/** React belongs to the ui module. */
const importsReact = {
  regex: String.raw`^react(-dom)?(/|$)`,
  message: "Only ui may import React (ADR 0003).",
};

/**
 * A deep import into engine internals, e.g. "../engine/queueing".
 * Allowed: "../engine", "../engine/index" and "../engine/index.ts".
 */
const deepImportsEngine = {
  regex: String.raw`(^|/)engine/(?!index(\.ts)?$)`,
  message: "Import the engine only through its entry point, e.g. '../engine' (ADR 0003).",
};

/** From e2e/: anything above the folder, e.g. "../src/ui/App" or "../vite.config". */
const importsOutsideE2e = {
  regex: String.raw`^\.\.(/|$)|(^|/)src(/|$)`,
  message: "Browser tests are black-box: drive the page, do not import the app's code.",
};

/** From scripts/: the app's code. The screenshot script may share e2e/helpers.ts. */
const importsSrc = {
  regex: String.raw`(^|/)src(/|$)`,
  message: "The screenshot script is black-box: drive the page, do not import the app's code.",
};

/**
 * Turns an import pattern into a no-restricted-syntax entry for import("...").
 * Selector regexes are delimited by "/", so slashes are written as \x2F.
 *
 * @param {{ regex: string, message: string }} pattern
 */
function dynamicImportOf({ regex, message }) {
  const selectorRegex = regex.replaceAll("/", String.raw`\x2F`);
  return { selector: `ImportExpression[source.value=/${selectorRegex}/]`, message };
}

// no-restricted-syntax entries. A later config block replaces this rule's
// options instead of merging them, so each module block lists all it needs.

const noRequire = [
  {
    selector: "CallExpression[callee.name='require']",
    message: "Use ES module imports, not require() (ADR 0003).",
  },
  {
    selector: "TSExternalModuleReference",
    message: "Use ES module imports, not require() (ADR 0003).",
  },
];

/** import(someVariable) cannot be checked against the boundaries. */
const noComputedDynamicImport = {
  selector: "ImportExpression[source.type!='Literal']",
  message: "Dynamic import() needs a plain string so the boundaries can be checked (ADR 0003).",
};

const noDynamicImport = {
  selector: "ImportExpression",
  message: "The engine may not use dynamic import() (ADR 0003).",
};

// Determinism (ADR 0002): the same scenario and choices give the same result,
// so no clock and no unseeded randomness. `globalThis` and friends are banned
// because they reach the same APIs (`globalThis.Math.random()`).
// Aliasing (`const M = Math; M.random()`) cannot be caught statically and is
// left to code review.

const useTick = "Must be deterministic (ADR 0002). Use the simulation tick instead.";
const useSeededRandom = "Must be deterministic (ADR 0002). Use a seeded random source.";
const noGlobalObject = "Must be deterministic (ADR 0002). Do not reach APIs through the global object.";

const deterministicGlobals = [
  { name: "Date", message: useTick },
  { name: "performance", message: useTick },
  { name: "crypto", message: useSeededRandom },
  { name: "globalThis", message: noGlobalObject },
  { name: "self", message: noGlobalObject },
  { name: "window", message: noGlobalObject },
  { name: "global", message: noGlobalObject },
];

const deterministicProperties = [
  { object: "Math", property: "random", message: useSeededRandom },
  { object: "Date", property: "now", message: useTick },
  { object: "performance", property: "now", message: useTick },
];

export default defineConfig(
  { ignores: ["dist", "coverage", "playwright-report", "test-results", "blob-report"] },

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Plain JavaScript (this file) is not part of a typed lint run.
  {
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Node tooling: config files and repo-level tests.
  {
    files: ["*.js", "*.ts", "tests/**"],
    languageOptions: { globals: globals.node },
  },

  // Browser tests: black-box, so they reach the app only through the page.
  // Node globals for the test runner; browser globals for code passed to
  // page.evaluate, which runs in the page.
  {
    files: ["e2e/**"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "no-restricted-imports": ["error", { patterns: [importsOutsideE2e] }],
      "no-restricted-syntax": ["error", ...noRequire, noComputedDynamicImport, dynamicImportOf(importsOutsideE2e)],
    },
  },

  // The screenshot script: black-box like the browser tests, and may reuse
  // their helpers.
  {
    files: ["scripts/**"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      "no-restricted-imports": ["error", { patterns: [importsSrc] }],
      "no-restricted-syntax": ["error", ...noRequire, noComputedDynamicImport, dynamicImportOf(importsSrc)],
    },
  },

  // Everything in src/ belongs to one of the three modules.
  {
    files: ["src/**"],
    ignores: ["src/engine/**", "src/ui/**", "src/scenarios/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "Program", message: "Code lives in src/engine, src/scenarios or src/ui (ADR 0003)." },
      ],
    },
  },

  // ui: may use the engine (entry point only) and scenarios.
  {
    files: ["src/ui/**"],
    languageOptions: { globals: globals.browser },
    rules: {
      "no-restricted-imports": ["error", { patterns: [deepImportsEngine] }],
      "no-restricted-syntax": [
        "error",
        ...noRequire,
        noComputedDynamicImport,
        dynamicImportOf(deepImportsEngine),
      ],
    },
  },

  // scenarios: pure, deterministic data. May use the engine entry point only.
  {
    files: ["src/scenarios/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [deepImportsEngine, importsUi, importsReact] }],
      "no-restricted-syntax": [
        "error",
        ...noRequire,
        noComputedDynamicImport,
        dynamicImportOf(deepImportsEngine),
        dynamicImportOf(importsUi),
        dynamicImportOf(importsReact),
      ],
      "no-restricted-globals": ["error", ...deterministicGlobals],
      "no-restricted-properties": ["error", ...deterministicProperties],
    },
  },

  // engine: pure, deterministic TypeScript. Imports nothing from the app and
  // loads nothing at runtime.
  {
    files: ["src/engine/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [importsUi, importsScenarios, importsReact] }],
      "no-restricted-syntax": ["error", ...noRequire, noDynamicImport],
      "no-restricted-globals": ["error", ...deterministicGlobals],
      "no-restricted-properties": ["error", ...deterministicProperties],
    },
  },
);
