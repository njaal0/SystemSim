import { describe, expect, it } from "vitest";

import { MAX_ACTIONS_PER_STEP } from "../../engine/index.ts";
import { getScenario } from "../../scenarios/index.ts";
import { initialPlaybackState, playbackReducer, type PlaybackAction, type PlaybackState } from "./reducer.ts";

function scenarioData(id: string): unknown {
  const entry = getScenario(id);
  if (entry === undefined) throw new Error(`no scenario ${id}`);
  return entry.data;
}

function run(actions: PlaybackAction[], from: PlaybackState = initialPlaybackState): PlaybackState {
  return actions.reduce(playbackReducer, from);
}

/** Freezes a value and everything reachable from it, so any mutation throws in strict mode. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return value;
}

const loadColdCache: PlaybackAction = { type: "load", scenario: scenarioData("cold-cache") };
const loadGrowingPains: PlaybackAction = { type: "load", scenario: scenarioData("growing-pains") };

describe("playbackReducer", () => {
  it("starts idle with nothing loaded", () => {
    expect(initialPlaybackState.status).toBe("idle");
    expect(initialPlaybackState.engine).toBeNull();
  });

  it("load gives tick 0, an empty history and status ready", () => {
    const state = run([loadColdCache]);

    expect(state.status).toBe("ready");
    expect(state.simState?.tick).toBe(0);
    expect(state.history).toEqual([]);
    expect(state.events).toEqual([]);
    expect(state.scenario?.id).toBe("cold-cache");
    expect(state.choices.length).toBeGreaterThan(0);
    expect(state.error).toBeNull();
  });

  it("adds exactly one history entry per engine tick", () => {
    let state = run([loadColdCache]);
    state = playbackReducer(state, { type: "tick" });
    expect(state.history.map((m) => m.tick)).toEqual([0]);

    state = playbackReducer(state, { type: "tick", ticks: 4 });
    expect(state.history.map((m) => m.tick)).toEqual([0, 1, 2, 3, 4]);
    expect(state.simState?.tick).toBe(5);
  });

  it("does not mutate the previous state or the engine state", () => {
    const loaded = deepFreeze(run([loadColdCache, { type: "choose", choiceId: "addAppServer" }]));
    const snapshot = structuredClone(loaded);

    const ticked = playbackReducer(loaded, { type: "tick", ticks: 3 });

    expect(ticked.error).toBeNull();
    expect(ticked.simState?.tick).toBe(3);
    expect(ticked).not.toBe(loaded);
    expect(loaded).toEqual(snapshot);
    expect(Object.isFrozen(loaded.engine)).toBe(true);
  });

  it("reset returns to tick 0 with an empty history and event log", () => {
    const state = run([loadColdCache, { type: "play" }, { type: "tick", ticks: 70 }, { type: "reset" }]);

    expect(state.simState?.tick).toBe(0);
    expect(state.history).toEqual([]);
    expect(state.events).toEqual([]);
    expect(state.status).toBe("ready");
  });

  it("loading another scenario starts it from tick 0", () => {
    const state = run([
      loadColdCache,
      { type: "tick", ticks: 70 },
      { type: "load", scenario: scenarioData("growing-pains") },
    ]);

    expect(state.scenario?.id).toBe("growing-pains");
    expect(state.simState?.tick).toBe(0);
    expect(state.history).toEqual([]);
    expect(state.events).toEqual([]);
  });

  it("play, pause and setSpeed change only status and speed", () => {
    let state = run([loadColdCache, { type: "play" }]);
    expect(state.status).toBe("playing");

    state = playbackReducer(state, { type: "setSpeed", speed: 4 });
    expect(state.speed).toBe(4);

    state = playbackReducer(state, { type: "pause" });
    expect(state.status).toBe("paused");
    expect(state.simState?.tick).toBe(0);
  });

  it("ignores play and ticks before a scenario is loaded", () => {
    expect(playbackReducer(initialPlaybackState, { type: "play" })).toBe(initialPlaybackState);
    expect(playbackReducer(initialPlaybackState, { type: "tick" })).toBe(initialPlaybackState);
  });

  it("a manual step from ready counts as paused", () => {
    expect(run([loadColdCache, { type: "tick" }]).status).toBe("paused");
  });

  it("a step that reaches the end sets finished, and further ticks are ignored", () => {
    const loaded = run([loadColdCache, { type: "play" }]);
    const duration = loaded.scenario?.durationTicks ?? 0;

    // Ask for more than is left: the engine stops at the end.
    const finished = playbackReducer(loaded, { type: "tick", ticks: duration + 10 });
    expect(finished.status).toBe("finished");
    expect(finished.history).toHaveLength(duration);
    expect(finished.simState?.tick).toBe(duration);

    expect(playbackReducer(finished, { type: "tick" })).toBe(finished);
    expect(playbackReducer(finished, { type: "play" })).toBe(finished);

    const again = playbackReducer(finished, { type: "reset" });
    expect(again.status).toBe("ready");
    expect(playbackReducer(again, { type: "tick" }).history).toHaveLength(1);
  });

  it("an invalid scenario sets error and does not throw", () => {
    const state = playbackReducer(initialPlaybackState, { type: "load", scenario: { not: "a scenario" } });

    expect(state.error).not.toBeNull();
    expect(state.status).toBe("idle");
    expect(state.engine).toBeNull();
  });

  it("an invalid scenario leaves a loaded one as it was", () => {
    const before = run([loadColdCache, { type: "tick", ticks: 5 }]);
    const after = playbackReducer(before, { type: "load", scenario: 42 });

    expect(after.error).not.toBeNull();
    expect(after.engine).toBe(before.engine);
    expect(after.history).toBe(before.history);
    expect(after.simState?.tick).toBe(5);
  });

  it("an engine error from a step is shown, pauses playback and clears on the next success", () => {
    const playing = run([loadColdCache, { type: "play" }]);
    const failed = playbackReducer(playing, { type: "tick", ticks: 0 });

    expect(failed.error).toMatch(/invalid command/);
    expect(failed.status).toBe("paused");
    expect(failed.history).toBe(playing.history);

    expect(playbackReducer(failed, { type: "tick" }).error).toBeNull();
  });

  describe("choices", () => {
    it("choose while paused queues the choice and does not advance time", () => {
      const paused = run([loadGrowingPains, { type: "tick", ticks: 5 }]);
      const chosen = playbackReducer(paused, { type: "choose", choiceId: "addDatabaseIndex" });

      expect(chosen.pendingActions).toEqual([{ type: "choose", choiceId: "addDatabaseIndex" }]);
      expect(chosen.simState?.tick).toBe(5);
      expect(chosen.history).toBe(paused.history);
      expect(chosen.engine).toBe(paused.engine);
      expect(chosen.status).toBe("paused");
    });

    it("the next tick applies pending choices on its first tick and clears them", () => {
      const state = run([
        loadGrowingPains,
        { type: "tick", ticks: 5 },
        { type: "choose", choiceId: "addDatabaseIndex" },
        { type: "tick", ticks: 3 },
      ]);

      expect(state.events).toContainEqual(expect.objectContaining({ tick: 5, kind: "choice" }));
      expect(state.events.filter((e) => e.kind === "choice")).toHaveLength(1);
      expect(state.pendingActions).toEqual([]);
      expect(state.simState?.tick).toBe(8);
    });

    it("choose while playing does not tick; the next timer tick applies it", () => {
      const playing = run([loadGrowingPains, { type: "play" }, { type: "tick" }]);
      const chosen = playbackReducer(playing, { type: "choose", choiceId: "addDatabaseIndex" });
      expect(chosen.simState?.tick).toBe(1);
      expect(chosen.status).toBe("playing");

      const ticked = playbackReducer(chosen, { type: "tick" });
      expect(ticked.events).toContainEqual(expect.objectContaining({ tick: 1, kind: "choice" }));
    });

    it("sends several pending choices in the order they were made", () => {
      const state = run([
        loadGrowingPains,
        { type: "choose", choiceId: "addDatabaseIndex" },
        { type: "choose", choiceId: "addCache" },
        { type: "tick" },
      ]);

      expect(state.events.filter((e) => e.kind === "choice")).toHaveLength(2);
    });

    it("an unknown choice id comes back as a rejected event and does not throw", () => {
      const state = run([loadColdCache, { type: "choose", choiceId: "noSuchChoice" }, { type: "tick" }]);

      expect(state.error).toBeNull();
      expect(state.events).toEqual([expect.objectContaining({ tick: 0, kind: "rejected" })]);
      expect(state.pendingActions).toEqual([]);
    });

    it("keeps pending choices when the step fails, and applies them on the next success", () => {
      const chosen = run([loadGrowingPains, { type: "choose", choiceId: "addDatabaseIndex" }]);
      const failed = playbackReducer(chosen, { type: "tick", ticks: 0 });
      expect(failed.error).not.toBeNull();
      expect(failed.pendingActions).toBe(chosen.pendingActions);

      const next = playbackReducer(failed, { type: "tick" });
      expect(next.events).toContainEqual(expect.objectContaining({ tick: 0, kind: "choice" }));
      expect(next.pendingActions).toEqual([]);
    });

    it("reset and load clear pending choices", () => {
      const chosen = run([loadGrowingPains, { type: "tick" }, { type: "choose", choiceId: "addDatabaseIndex" }]);

      expect(playbackReducer(chosen, { type: "reset" }).pendingActions).toEqual([]);
      expect(playbackReducer(chosen, loadColdCache).pendingActions).toEqual([]);
    });

    it("ignores choose when idle or finished", () => {
      expect(playbackReducer(initialPlaybackState, { type: "choose", choiceId: "addCache" })).toBe(initialPlaybackState);

      const finished = run([loadGrowingPains, { type: "tick", ticks: 600 }]);
      expect(finished.status).toBe("finished");
      expect(playbackReducer(finished, { type: "choose", choiceId: "addCache" })).toBe(finished);
    });

    it("ignores choices the step command would refuse, so they cannot block later steps", () => {
      const loaded = run([loadGrowingPains]);
      expect(playbackReducer(loaded, { type: "choose", choiceId: "" })).toBe(loaded);

      const full = run(Array.from({ length: MAX_ACTIONS_PER_STEP }, () => ({ type: "choose", choiceId: "addCache" }) as const), loaded);
      expect(full.pendingActions).toHaveLength(MAX_ACTIONS_PER_STEP);
      expect(playbackReducer(full, { type: "choose", choiceId: "addCache" })).toBe(full);
      expect(playbackReducer(full, { type: "tick" }).error).toBeNull();
    });
  });

  it("puts Cold cache's incident at tick 60 in the event log with its tick", () => {
    const state = run([loadColdCache, { type: "tick", ticks: 61 }]);

    expect(state.events).toContainEqual({ tick: 60, kind: "incident", text: "The cache server crashes" });
  });
});
