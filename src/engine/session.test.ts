import { describe, expect, it } from "vitest";

import { loadScenario } from "./scenario/load.ts";
import type { Scenario } from "./scenario/schema.ts";
import { createSimulation, step } from "./session.ts";
import type { SimState } from "./simulation/state.ts";

/** LB -> app -> db offering these choices. */
function scenario(availableChoices: string[], dbCores = 4): Scenario {
  const loaded = loadScenario({
    formatVersion: 1,
    id: "session-test",
    title: "Session test",
    summary: "An online shop.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks: 50 },
    architecture: {
      nodes: [
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: { servers: 2 } },
        { id: "db", type: "database", config: { cores: dbCores, serviceTimeMs: { read: 8, write: 15 } } },
      ],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db" },
      ],
      entry: "lb",
    },
    load: { users: { pattern: "steady", users: 100 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [],
    availableChoices,
  });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  return loaded.scenario;
}

function created(input: Scenario): SimState {
  const result = createSimulation(input);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.state;
}

describe("session: createSimulation", () => {
  it("accepts registered choices", () => {
    expect(created(scenario(["addCache", "upgradeDatabase"])).availableChoices).toEqual(["addCache", "upgradeDatabase"]);
  });

  it("rejects an unknown choice id, at its index in availableChoices", () => {
    expect(createSimulation(scenario(["addCache", "teleport", "toString"]))).toEqual({
      ok: false,
      errors: [
        { path: "availableChoices[1]", message: 'unknown choice "teleport"' },
        { path: "availableChoices[2]", message: 'unknown choice "toString"' },
      ],
    });
  });

  it("reports the core's errors and unknown choices together", () => {
    const bad = scenario(["teleport"]);
    const input: Scenario = {
      ...bad,
      architecture: {
        ...bad.architecture,
        nodes: bad.architecture.nodes.map((n) => (n.id === "db" ? { ...n, config: { cores: 0 } } : n)),
      },
    };
    const result = createSimulation(input);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.map((e) => e.path)).toEqual(["architecture.nodes[2].config.cores", "availableChoices[0]"]);
  });
});

describe("session: step", () => {
  it("looks choices up in the registry", () => {
    const { state, metrics } = step(created(scenario(["addCache"])), [{ type: "choose", choiceId: "addCache" }]);
    expect(metrics.events[0]).toEqual({ kind: "choice", text: "Add a cache" });
    expect(state.nodes.map((n) => n.id)).toEqual(["lb", "app", "db", "cache"]);
  });

  it("takes no actions by default", () => {
    const start = created(scenario([]));
    expect(step(start)).toEqual(step(start, []));
  });
});
