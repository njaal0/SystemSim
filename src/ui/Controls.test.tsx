import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Controls } from "./Controls.tsx";
import { initialPlaybackState, playbackReducer, type PlaybackAction, type PlaybackState } from "./playback/index.ts";
import { scenarioData } from "./testRuns.ts";

function renderControls(state: PlaybackState): void {
  render(
    <Controls state={state} onPlay={vi.fn()} onPause={vi.fn()} onStep={vi.fn()} onReset={vi.fn()} onSpeed={vi.fn()} />,
  );
}

// App cannot make the engine fail (its built-in scenarios are valid), so the
// error path is tested on Controls directly.
describe("Controls", () => {
  it("shows an engine error in an alert", () => {
    renderControls({ ...initialPlaybackState, error: "step: ticks must be at least 1" });

    expect(screen.getByRole("alert").textContent).toBe("step: ticks must be at least 1");
  });

  it("shows no alert without an error", () => {
    renderControls(initialPlaybackState);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers Show run summary only while the run is finished", () => {
    const onShowSummary = vi.fn();
    const props = { onPlay: vi.fn(), onPause: vi.fn(), onStep: vi.fn(), onReset: vi.fn(), onSpeed: vi.fn(), onShowSummary };
    const { rerender } = render(<Controls state={{ ...initialPlaybackState, status: "paused" }} {...props} />);
    expect(screen.queryByRole("button", { name: "Show run summary" })).toBeNull();

    rerender(<Controls state={{ ...initialPlaybackState, status: "finished" }} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Show run summary" }));

    expect(onShowSummary).toHaveBeenCalledTimes(1);
  });

  describe("the current tick", () => {
    /** Cold cache, with its run set to this many ticks. */
    function coldCacheOf(durationTicks: number): PlaybackAction {
      return { type: "load", scenario: { ...(scenarioData("cold-cache") as object), timeline: { durationTicks } } };
    }

    /** The status line, and the current tick's box in it. */
    function status(): { line: string | null; tick: HTMLElement | null } {
      const line = screen.getByText((_, element) => element?.classList.contains("controls__status") === true);
      return { line: line.textContent, tick: line.querySelector<HTMLElement>(".controls__tick") };
    }

    it.each([
      [300, "3ch"],
      [1200, "4ch"],
    ])("in a %d-tick run is as wide as the last tick's digits from the start, so the line never rewraps", (ticks, width) => {
      const props = { onPlay: vi.fn(), onPause: vi.fn(), onStep: vi.fn(), onReset: vi.fn(), onSpeed: vi.fn() };
      const loaded = playbackReducer(initialPlaybackState, coldCacheOf(ticks));
      const { rerender } = render(<Controls state={loaded} {...props} />);
      expect(status().line).toBe(`0 of ${String(ticks)} ticks run`);
      expect(status().tick?.textContent).toBe("0");
      expect(status().tick?.style.width).toBe(width);

      rerender(<Controls state={playbackReducer(loaded, { type: "tick", ticks: 7 })} {...props} />);
      expect(status().line).toBe(`7 of ${String(ticks)} ticks run`);
      expect(status().tick?.textContent).toBe("7");
      expect(status().tick?.style.width).toBe(width);
    });
  });
});
