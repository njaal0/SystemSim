import { describe, expect, it } from "vitest";

import { handle, MAX_ACTIONS_PER_STEP, MAX_TICKS_PER_STEP, type EngineEvent, type EngineState } from "./api.ts";

/** An online shop, LB -> app -> db, offering two choices. */
function shop(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    formatVersion: 1,
    id: "api-test",
    title: "API test",
    summary: "An online shop under steady load.",
    app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
    timeline: { durationTicks: 20, compressedTime: "about 20 minutes" },
    architecture: {
      nodes: [
        { id: "lb", type: "loadBalancer", config: {} },
        { id: "app", type: "appServer", config: { servers: 2 } },
        { id: "db", type: "database", config: { cores: 4, serviceTimeMs: { read: 8, write: 15 } } },
      ],
      edges: [
        { from: "lb", to: "app" },
        { from: "app", to: "db", retries: 2 },
      ],
      entry: "lb",
    },
    load: { users: { pattern: "steady", users: 300 }, requestsPerUserPerSecond: 1, readRatio: 0.9 },
    incidents: [],
    availableChoices: ["addCache", "upgradeDatabase"],
    ...overrides,
  };
}

/** Runs the commands in order, from no engine, and returns the final engine and all events. */
function runAll(commands: unknown[], start: EngineState | null = null): { engine: EngineState | null; events: EngineEvent[] } {
  let engine = start;
  const events: EngineEvent[] = [];
  for (const command of commands) {
    const result = handle(engine, command);
    engine = result.engine;
    events.push(...result.events);
  }
  return { engine, events };
}

function loadedEngine(): EngineState {
  const { engine } = handle(null, { type: "load", scenario: shop() });
  if (engine === null) throw new Error("the test scenario did not load");
  return engine;
}

function only<T>(events: T[]): T {
  expect(events).toHaveLength(1);
  return events[0] as T;
}

describe("handle: load", () => {
  it("gives a loaded event with the summary, the initial state and the choices", () => {
    const { engine, events } = handle(null, { type: "load", scenario: shop() });
    expect(only(events)).toEqual({
      type: "loaded",
      scenario: {
        id: "api-test",
        title: "API test",
        summary: "An online shop under steady load.",
        app: { name: "Online shop", requestClasses: { read: "Browse products", write: "Place order" } },
        durationTicks: 20,
        compressedTime: "about 20 minutes",
      },
      state: engine?.current,
      choices: [
        { id: "addCache", label: "Add a cache", description: expect.any(String) as string, available: true },
        { id: "upgradeDatabase", label: expect.any(String) as string, description: expect.any(String) as string, available: true },
      ],
    });
    expect(engine?.current.tick).toBe(0);
    expect(engine?.initial).toBe(engine?.current);
  });

  it("leaves compressedTime out of the summary when the scenario has none", () => {
    const { events } = handle(null, { type: "load", scenario: shop({ timeline: { durationTicks: 20 } }) });
    const event = only(events);
    expect(event.type === "loaded" && "compressedTime" in event.scenario).toBe(false);
  });

  it("gives one error event per problem, with paths, and keeps the old engine", () => {
    const old = loadedEngine();
    const { engine, events } = handle(old, { type: "load", scenario: shop({ title: "", titel: "typo" }) });
    expect(engine).toBe(old);
    expect(events).toEqual([
      { type: "error", path: "title", message: expect.any(String) as string },
      { type: "error", path: "titel", message: "unknown field" },
    ]);
  });

  it("rejects a choice that is not registered", () => {
    const { engine, events } = handle(null, { type: "load", scenario: shop({ availableChoices: ["addCache", "teleport"] }) });
    expect(engine).toBeNull();
    expect(events).toEqual([{ type: "error", path: "availableChoices[1]", message: 'unknown choice "teleport"' }]);
  });

  it("replaces a loaded scenario with a new one", () => {
    const { engine } = runAll([
      { type: "load", scenario: shop() },
      { type: "step", ticks: 5 },
      { type: "load", scenario: shop({ id: "second" }) },
    ]);
    expect(engine?.scenario.id).toBe("second");
    expect(engine?.current.tick).toBe(0);
  });
});

describe("handle: step", () => {
  it("runs the requested number of ticks", () => {
    const { engine, events } = handle(loadedEngine(), { type: "step", ticks: 7 });
    const event = only(events);
    expect(event.type).toBe("ticked");
    if (event.type !== "ticked") return;
    expect(event.metrics.map((m) => m.tick)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(event.state.tick).toBe(7);
    expect(engine?.current).toBe(event.state);
  });

  it("applies the actions on the first tick only, and updates the choices", () => {
    const { events } = handle(loadedEngine(), { type: "step", ticks: 3, actions: [{ type: "choose", choiceId: "addCache" }] });
    const event = only(events);
    if (event.type !== "ticked") throw new Error("expected a ticked event");
    expect(event.metrics[0]?.events).toContainEqual({ kind: "choice", text: "Add a cache" });
    expect(event.metrics[1]?.events).toEqual([]);
    expect(event.metrics[2]?.events).toEqual([]);
    expect(event.state.appliedChoices).toEqual(["addCache"]);
    expect(event.choices.map((c) => [c.id, c.available])).toEqual([
      ["addCache", false],
      ["upgradeDatabase", true],
    ]);
  });

  it("stops at the end of the timeline, emits finished, then refuses to step", () => {
    const first = handle(loadedEngine(), { type: "step", ticks: 15 });
    expect(first.events.map((e) => e.type)).toEqual(["ticked"]);

    const second = handle(first.engine, { type: "step", ticks: 10 });
    expect(second.events.map((e) => e.type)).toEqual(["ticked", "finished"]);
    const ticked = second.events[0];
    expect(ticked?.type === "ticked" && ticked.metrics.map((m) => m.tick)).toEqual([15, 16, 17, 18, 19]);
    expect(second.engine?.current.tick).toBe(20);

    const third = handle(second.engine, { type: "step", ticks: 1 });
    expect(third.engine).toBe(second.engine);
    expect(third.events).toEqual([{ type: "error", message: "the scenario has finished; reset to run it again" }]);
  });

  it("finishes exactly at the end of the timeline", () => {
    const { events } = handle(loadedEngine(), { type: "step", ticks: 20 });
    expect(events.map((e) => e.type)).toEqual(["ticked", "finished"]);
  });

  it("accepts up to MAX_TICKS_PER_STEP ticks", () => {
    const long = handle(null, { type: "load", scenario: shop({ timeline: { durationTicks: 1000 } }) });
    const { events } = handle(long.engine, { type: "step", ticks: MAX_TICKS_PER_STEP });
    const event = only(events);
    expect(event.type === "ticked" && event.metrics).toHaveLength(MAX_TICKS_PER_STEP);
  });
});

describe("handle: reset", () => {
  it("goes back to tick 0 and replays identically", () => {
    const commands = [{ type: "step", ticks: 5, actions: [{ type: "choose", choiceId: "addCache" }] }, { type: "step", ticks: 4 }];
    const before = runAll(commands, loadedEngine());

    const reset = handle(before.engine, { type: "reset" });
    expect(only(reset.events)).toEqual(only(handle(null, { type: "load", scenario: shop() }).events));
    expect(reset.engine?.current.tick).toBe(0);

    const after = runAll(commands, reset.engine);
    expect(after.events).toEqual(before.events);
  });

  it("works after the run has finished", () => {
    const { engine, events } = runAll([{ type: "step", ticks: 20 }, { type: "reset" }, { type: "step", ticks: 1 }], loadedEngine());
    expect(events.map((e) => e.type)).toEqual(["ticked", "finished", "loaded", "ticked"]);
    expect(engine?.current.tick).toBe(1);
  });
});

describe("handle: errors, never throws", () => {
  it.each([{ type: "step", ticks: 1 }, { type: "reset" }])("refuses %j before a scenario is loaded", (command) => {
    expect(handle(null, command)).toEqual({ engine: null, events: [{ type: "error", message: "no scenario loaded" }] });
  });

  it.each([
    ["null", null],
    ["a number", 42],
    ["an unknown type", { type: "x" }],
    ["negative ticks", { type: "step", ticks: -1 }],
    ["zero ticks", { type: "step", ticks: 0 }],
    ["fractional ticks", { type: "step", ticks: 1.5 }],
    ["too many ticks", { type: "step", ticks: 1e9 }],
    ["missing ticks", { type: "step" }],
    ["a malformed action", { type: "step", ticks: 1, actions: [{ type: "explode" }] }],
    [
      "too many actions",
      { type: "step", ticks: 1, actions: Array.from({ length: MAX_ACTIONS_PER_STEP + 1 }, () => ({ type: "setTraffic", multiplier: 1 })) },
    ],
    ["an unknown field", { type: "reset", force: true }],
  ])("gives an error event for %s and keeps the engine", (_name, command) => {
    const engine = loadedEngine();
    const result = handle(engine, command);
    expect(result.engine).toBe(engine);
    expect(result.events.length).toBeGreaterThan(0);
    for (const event of result.events) {
      expect(event).toMatchObject({ type: "error", message: expect.stringContaining("invalid command") as string });
    }
  });

  it("accepts MAX_ACTIONS_PER_STEP actions", () => {
    const actions = Array.from({ length: MAX_ACTIONS_PER_STEP }, () => ({ type: "setTraffic", multiplier: 1 }));
    expect(only(handle(loadedEngine(), { type: "step", ticks: 1, actions }).events).type).toBe("ticked");
  });

  // Without the length cap checked first, zod makes one issue per hole and the
  // process runs out of memory (or at least blows the 1 s test timeout).
  it("rejects a huge sparse actions array quickly, with one error event", { timeout: 1000 }, () => {
    const engine = loadedEngine();
    const result = handle(engine, { type: "step", ticks: 1, actions: new Array(1e7) });
    expect(result.engine).toBe(engine);
    expect(result.events).toEqual([{ type: "error", path: "actions", message: expect.stringContaining("invalid command") as string }]);
  });

  it("names the offending field", () => {
    expect(handle(loadedEngine(), { type: "step", ticks: 1e9 }).events).toEqual([
      { type: "error", path: "ticks", message: expect.stringContaining("invalid command") as string },
    ]);
  });

  it("turns a corrupt revived state into an error event", () => {
    const revived = JSON.parse(JSON.stringify(loadedEngine())) as EngineState;
    const corrupt: EngineState = {
      ...revived,
      current: { ...revived.current, edges: revived.current.edges.map((e) => (e.to === "db" ? { ...e, to: "ghost" } : e)) },
    };
    const result = handle(corrupt, { type: "step", ticks: 3 });
    expect(result.engine).toBe(corrupt);
    expect(result.events).toEqual([{ type: "error", message: expect.stringContaining("corrupt simulation state") as string }]);
  });

  it.each([
    ["current.durationTicks is NaN", (e: EngineState) => ({ ...e, current: { ...e.current, durationTicks: NaN } })],
    ["current.tick is NaN", (e: EngineState) => ({ ...e, current: { ...e.current, tick: NaN } })],
    ["current.tick is a string", (e: EngineState) => ({ ...e, current: { ...e.current, tick: "5" } })],
    ["initial.tick is negative", (e: EngineState) => ({ ...e, initial: { ...e.initial, tick: -1 } })],
    ["the scenario is missing", (e: EngineState) => ({ ...e, scenario: undefined })],
  ])("turns a revived state where %s into an error event, for step and reset", (_name, corrupt) => {
    const engine = corrupt(loadedEngine()) as unknown as EngineState;
    for (const command of [{ type: "step", ticks: 1 }, { type: "reset" }]) {
      const result = handle(engine, command);
      expect(result.engine).toBe(engine);
      expect(result.events).toEqual([{ type: "error", message: expect.stringContaining("corrupt engine state") as string }]);
    }
  });

  it("reads durationTicks and the choices from the simulation state, not the scenario", () => {
    const engine = loadedEngine();
    const state = { ...engine.current, durationTicks: 3, availableChoices: ["upgradeDatabase"] };
    const mismatched: EngineState = {
      scenario: { ...engine.scenario, timeline: { durationTicks: 999 } },
      initial: state,
      current: state,
    };

    const reset = only(handle(mismatched, { type: "reset" }).events);
    expect(reset.type === "loaded" && reset.scenario.durationTicks).toBe(3);
    expect(reset.type === "loaded" && reset.choices.map((c) => c.id)).toEqual(["upgradeDatabase"]);

    const stepped = handle(mismatched, { type: "step", ticks: 10 });
    expect(stepped.events.map((e) => e.type)).toEqual(["ticked", "finished"]);
    const ticked = stepped.events[0];
    expect(ticked?.type === "ticked" && ticked.choices.map((c) => c.id)).toEqual(["upgradeDatabase"]);
  });

  it("turns an unknown choice in a revived state into an error event", () => {
    const engine = loadedEngine();
    const corrupt: EngineState = { ...engine, initial: { ...engine.initial, availableChoices: ["teleport"] } };
    expect(handle(corrupt, { type: "reset" }).events).toEqual([
      { type: "error", message: expect.stringContaining('unknown choice "teleport"') as string },
    ]);
  });

  it("turns a command whose getter throws into an error event", () => {
    const hostile = {
      get type(): string {
        throw new Error("boom");
      },
    };
    expect(handle(null, hostile).events).toEqual([{ type: "error", message: expect.stringContaining("boom") as string }]);
  });
});

describe("handle: serialisable and deterministic", () => {
  const commands = [
    { type: "load", scenario: shop() },
    { type: "step", ticks: 4 },
    { type: "step", ticks: 3, actions: [{ type: "setTraffic", multiplier: 3 }] },
    { type: "step", ticks: 2, actions: [{ type: "choose", choiceId: "addCache" }] },
    { type: "step", ticks: 6 },
    { type: "step", ticks: 10 },
    { type: "reset" },
    { type: "step", ticks: 2 },
  ];

  it("gives the same events when the engine state goes through JSON between every command", () => {
    const uninterrupted = runAll(commands);

    let engine: EngineState | null = null;
    const events: EngineEvent[] = [];
    for (const command of commands) {
      const revived = JSON.parse(JSON.stringify(engine)) as EngineState | null;
      const result = handle(revived, command);
      engine = result.engine;
      events.push(...result.events);
    }

    expect(events).toEqual(uninterrupted.events);
    expect(events.some((e) => e.type === "finished")).toBe(true);
  });

  it("never mutates the engine state or the command it is given", () => {
    const engine = deepFreeze(loadedEngine());
    const command = deepFreeze({ type: "step", ticks: 5, actions: [{ type: "choose", choiceId: "addCache" }] });
    expect(handle(engine, command).events.map((e) => e.type)).toEqual(["ticked"]);
    expect(handle(engine, deepFreeze({ type: "reset" })).events.map((e) => e.type)).toEqual(["loaded"]);
  });

  it("gives deep-equal events for two identical command sequences", () => {
    expect(runAll(commands).events).toEqual(runAll(commands).events);
  });
});

/** Freezes `value` and everything reachable from it, so any write throws in strict mode. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
