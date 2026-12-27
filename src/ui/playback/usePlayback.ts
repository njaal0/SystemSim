// The React side of playback (ADR 0005): the reducer in reducer.ts, driven by
// a timer while playing.
//
// Speed design: the timer always fires ASSUMED_TICKS_PER_SECOND times a
// second, and each firing advances `speed` ticks. So 1× is 3 ticks a second
// and 8× is 24, sent as 3 steps of 8 ticks. The display refresh rate stays
// the same at every speed, and the interval never gets short enough to
// matter for the browser.
//
// The timer is plain setInterval, so tests replace it with Vitest's fake
// timers. It lives in an effect keyed on status and speed: the cleanup clears
// it on pause, on finish (the status changes), on a speed change and on
// unmount. Under StrictMode the effect runs, is cleaned up and runs again,
// which leaves exactly one timer.

import { useEffect, useMemo, useReducer } from "react";

import { ASSUMED_TICKS_PER_SECOND } from "../../scenarios/index.ts";
import { initialPlaybackState, playbackReducer, type PlaybackState, type Speed } from "./reducer.ts";

/** Time between timer firings: 333 ms, so 1× gives 3 ticks a second. */
export const TIMER_INTERVAL_MS = Math.floor(1000 / ASSUMED_TICKS_PER_SECOND);

export interface Playback {
  readonly state: PlaybackState;
  /** Load a scenario's data (untrusted; the engine validates it). */
  readonly load: (scenario: unknown) => void;
  readonly play: () => void;
  readonly pause: () => void;
  readonly setSpeed: (speed: Speed) => void;
  /** Back to tick 0 of the current scenario. */
  readonly reset: () => void;
  /** Advance one tick by hand. */
  readonly stepOnce: () => void;
  /**
   * Make a choice, e.g. "addCache". It does not advance time: it applies at
   * the start of the next tick (the next timer firing while playing, the next
   * stepOnce while paused), because the engine applies choices only in a step.
   */
  readonly choose: (choiceId: string) => void;
}

/** Playback state and controls. With `initialScenario`, starts loaded and ready. */
export function usePlayback(initialScenario?: unknown): Playback {
  const [state, dispatch] = useReducer(playbackReducer, initialScenario, initPlayback);

  const { status, speed } = state;
  useEffect(() => {
    if (status !== "playing") return;
    const timer = setInterval(() => {
      dispatch({ type: "tick", ticks: speed });
    }, TIMER_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [status, speed]);

  // dispatch never changes, so the callbacks are created once.
  const controls = useMemo(
    () => ({
      load: (scenario: unknown) => {
        dispatch({ type: "load", scenario });
      },
      play: () => {
        dispatch({ type: "play" });
      },
      pause: () => {
        dispatch({ type: "pause" });
      },
      setSpeed: (newSpeed: Speed) => {
        dispatch({ type: "setSpeed", speed: newSpeed });
      },
      reset: () => {
        dispatch({ type: "reset" });
      },
      stepOnce: () => {
        dispatch({ type: "tick", ticks: 1 });
      },
      choose: (choiceId: string) => {
        dispatch({ type: "choose", choiceId });
      },
    }),
    [],
  );

  return { state, ...controls };
}

function initPlayback(initialScenario: unknown): PlaybackState {
  return initialScenario === undefined
    ? initialPlaybackState
    : playbackReducer(initialPlaybackState, { type: "load", scenario: initialScenario });
}
