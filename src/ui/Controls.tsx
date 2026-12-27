// Playback controls: play or pause, step, reset and speed, plus a status line
// with the ticks run, the finished message and any engine error.
//
// Buttons that would do nothing in the current status are disabled. Step is
// also disabled while playing: the timer is already advancing the run.
//
// Play/Pause, Step and Reset can become disabled while they have focus (Reset
// after it is used, Pause at the end of a run, Step on the last tick). A
// native `disabled` button drops focus to <body>, so these use
// aria-disabled instead (softDisabled.ts): they stay focusable, and their
// handlers do nothing.
//
// The finished message goes in a role="status" region that is always
// rendered, so screen readers announce it when it appears. The tick count is
// not live, because it changes several times a second.
//
// While the run is finished, "Show run summary" next to the finished message
// reopens the debrief (debrief/RunDebrief.tsx), which opens by itself when
// the run ends. The parent passes a ref to it so focus can return there when
// the debrief closes.

import type { Ref } from "react";

import { SPEEDS, type PlaybackState, type Speed } from "./playback/index.ts";
import { softDisabled } from "./softDisabled.ts";

export interface ControlsProps {
  readonly state: PlaybackState;
  readonly onPlay: () => void;
  readonly onPause: () => void;
  readonly onStep: () => void;
  readonly onReset: () => void;
  readonly onSpeed: (speed: Speed) => void;
  /** Reopens the run summary; the button is shown only while the run is finished. */
  readonly onShowSummary?: () => void;
  readonly summaryButtonRef?: Ref<HTMLButtonElement>;
}

export function Controls({
  state,
  onPlay,
  onPause,
  onStep,
  onReset,
  onSpeed,
  onShowSummary,
  summaryButtonRef,
}: ControlsProps) {
  const { status, speed, scenario, simState, error } = state;
  const loaded = status !== "idle";
  const playing = status === "playing";
  const finished = status === "finished";

  return (
    <section className="app__panel app__controls" aria-labelledby="controls-heading">
      <h2 id="controls-heading">Playback</h2>
      <div className="controls">
        <div className="controls__group">
          <button
            type="button"
            className="button--primary"
            {...softDisabled(!loaded || finished, playing ? onPause : onPlay)}
          >
            {playing ? "Pause" : "Play"}
          </button>
          <button type="button" {...softDisabled(!loaded || finished || playing, onStep)}>
            Step one tick
          </button>
          <button type="button" {...softDisabled(!loaded || status === "ready", onReset)}>
            Reset
          </button>
        </div>
        <div className="controls__group controls__group--speed" role="group" aria-label="Speed">
          {SPEEDS.map((option) => (
            <button
              key={option}
              type="button"
              className="controls__speed"
              aria-pressed={option === speed}
              aria-label={`Speed ${String(option)}×`}
              onClick={() => {
                onSpeed(option);
              }}
              disabled={!loaded}
            >
              {option}×
            </button>
          ))}
        </div>
      </div>
      {scenario !== null && simState !== null && (
        <p className="controls__status">
          {simState.tick} of {scenario.durationTicks} ticks run
          {scenario.compressedTime !== undefined && (
            <span className="controls__compressed">
              {" "}
              ({scenario.durationTicks} ticks = {scenario.compressedTime})
            </span>
          )}
        </p>
      )}
      <p className="controls__finished" role="status">
        {finished ? "Finished — reset to run again" : ""}
      </p>
      {finished && onShowSummary !== undefined && (
        <button ref={summaryButtonRef} type="button" className="controls__summary" onClick={onShowSummary}>
          Show run summary
        </button>
      )}
      {error !== null && (
        <p className="controls__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
