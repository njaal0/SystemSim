// Playback controls, as a slim toolbar: play or pause, step, reset and speed,
// then the tick progress (a thin bar and "75 of 300 ticks run"), the
// finished message and any engine error.
//
// The bar is decorative (aria-hidden): the text next to it says the same,
// and a progressbar role would only repeat it.
//
// The status line is kept short and a constant width, so the toolbar fits
// on one row from 1024 px and never rewraps during a run: the current tick
// sits in a box as wide as the scenario's last tick ("7" takes the room of
// "300"), and the finished message is one word. A scenario's compressed time
// (Growing pains' "about 6 months") is not repeated here: its summary, the
// intro's "Read more" and the graphs' time axis say it.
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

/**
 * The current tick's width: as many character widths as the last tick has
 * digits, e.g. "3ch" for 300. The status line is monospaced, so every digit
 * is one ch wide.
 */
function tickWidth(durationTicks: number): string {
  return `${String(String(durationTicks).length)}ch`;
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

  const progress =
    scenario !== null && simState !== null && scenario.durationTicks > 0
      ? Math.min(1, simState.tick / scenario.durationTicks)
      : 0;

  return (
    <section className="app__panel app__controls" aria-labelledby="controls-heading">
      <h2 id="controls-heading" className="visually-hidden">
        Playback
      </h2>
      <div className="controls">
        <div className="controls__group">
          <button
            type="button"
            className="button--primary controls__play"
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
        <div className="controls__group segmented" role="group" aria-label="Speed">
          {SPEEDS.map((option) => (
            <button
              key={option}
              type="button"
              className="controls__speed segmented__option"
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
        {scenario !== null && simState !== null && (
          <div className="controls__progress">
            <p className="controls__status">
              <span className="controls__tick" style={{ width: tickWidth(scenario.durationTicks) }}>
                {simState.tick}
              </span>{" "}
              of {scenario.durationTicks} ticks run
            </p>
            <div className="controls__bar" aria-hidden="true">
              <div className="controls__bar-fill" style={{ width: `${String(progress * 100)}%` }} />
            </div>
          </div>
        )}
        <p className="controls__finished" role="status">
          {finished ? "Finished" : ""}
        </p>
        {finished && onShowSummary !== undefined && (
          <button ref={summaryButtonRef} type="button" className="controls__summary" onClick={onShowSummary}>
            Show run summary
          </button>
        )}
      </div>
      {error !== null && (
        <p className="controls__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
