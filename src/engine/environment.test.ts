import { describe, expect, it } from "vitest";

// Guard for the test setup in vite.config.ts: engine tests run in Node, not
// jsdom, so they prove the engine works without a DOM (ADR 0003).
describe("engine test environment", () => {
  it("has no DOM globals", () => {
    // The global object is read here only to check what it lacks.
    // eslint-disable-next-line no-restricted-globals
    const globals = globalThis as Record<string, unknown>;

    expect(globals["document"]).toBeUndefined();
    expect(globals["window"]).toBeUndefined();
  });
});
