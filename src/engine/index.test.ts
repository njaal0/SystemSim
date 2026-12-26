import { describe, expect, it } from "vitest";

import * as engine from "./index.ts";

describe("engine entry point", () => {
  it("exports only the public runtime surface", () => {
    expect(Object.keys(engine).sort()).toEqual([
      "CURRENT_FORMAT_VERSION",
      "MAX_ACTIONS_PER_STEP",
      "MAX_TICKS_PER_STEP",
      "handle",
      "loadScenario",
    ]);
  });

  it("loads a scenario through handle", () => {
    const scenario = {
      formatVersion: 1,
      id: "smoke",
      title: "Smoke test",
      summary: "One app server.",
      app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
      timeline: { durationTicks: 5 },
      architecture: { nodes: [{ id: "app", type: "appServer", config: {} }], edges: [], entry: "app" },
      load: { users: { pattern: "steady", users: 10 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
      incidents: [],
      availableChoices: [],
    };
    expect(engine.handle(null, { type: "load", scenario }).events.map((e) => e.type)).toEqual(["loaded"]);
  });
});
