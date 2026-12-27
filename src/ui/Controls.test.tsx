import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Controls } from "./Controls.tsx";
import { initialPlaybackState, type PlaybackState } from "./playback/index.ts";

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
});
