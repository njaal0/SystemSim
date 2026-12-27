import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    // Two Vitest projects, one per test environment. `extends: true` keeps
    // the shared config above (the React plugin) in each project.
    projects: [
      {
        // Engine, scenarios and repo-level tests run in plain Node with no DOM
        // globals, so an engine that touched the DOM would fail here
        // (ADR 0003). src/engine/environment.test.ts guards this.
        extends: true,
        test: {
          name: "node",
          include: ["src/engine/**/*.test.ts", "src/scenarios/**/*.test.ts", "tests/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        // React components need a DOM: jsdom provides one for UI tests only.
        extends: true,
        test: {
          name: "ui",
          include: ["src/ui/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          setupFiles: ["src/ui/test-setup.ts"],
          // Vitest replaces CSS with an empty string by default. Style tests
          // read a stylesheet's text with a `?raw` import, so let those through.
          css: { include: [/\.css\?raw$/] },
          // Some App tests step a whole 300-tick run through the page, which
          // takes 2-3 s here and more than the default 5 s on CI's runners.
          testTimeout: 20_000,
        },
      },
    ],
  },
});
