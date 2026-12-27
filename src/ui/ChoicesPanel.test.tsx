import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ChoicesPanel } from "./ChoicesPanel.tsx";
import { initialPlaybackState, playbackReducer, type PlaybackAction, type PlaybackState } from "./playback/index.ts";
import { scenarioData } from "./testRuns.ts";

/** The playback state after these actions, from nothing loaded. */
function stateAfter(...actions: PlaybackAction[]): PlaybackState {
  return actions.reduce(playbackReducer, initialPlaybackState);
}

/** The status line on a choice's card, or null if it has none. */
function cardStatus(label: string): string | null {
  const card = screen.getByRole("button", { name: label }).closest("li");
  if (card === null) throw new Error(`no card for ${label}`);
  return card.querySelector(".choices__status")?.textContent ?? null;
}

// App always loads a valid built-in scenario, so the nothing-loaded state
// (e.g. after a failed load) is tested on the panel directly.
describe("ChoicesPanel", () => {
  it("says nothing is loaded when idle, not that the scenario offers no choices", () => {
    render(<ChoicesPanel state={initialPlaybackState} onChoose={vi.fn()} />);

    expect(screen.getByText("No scenario is loaded.")).toBeDefined();
    expect(screen.queryByText(/offers no choices/)).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  describe("a pending choice's card", () => {
    const loaded: PlaybackAction = { type: "load", scenario: scenarioData("cold-cache") };
    const chosen: PlaybackAction = { type: "choose", choiceId: "addReadReplica" };

    it.each([
      ["before the first tick", stateAfter(loaded, chosen)],
      ["while paused", stateAfter(loaded, { type: "tick" }, chosen)],
    ])("says how to apply it %s", (_, state) => {
      expect(state.status).not.toBe("playing");
      render(<ChoicesPanel state={state} onChoose={vi.fn()} />);

      expect(cardStatus("Add a read replica")).toBe("Pending: step or play to apply it");
      expect(
        screen.getByRole("button", { name: "Add a read replica", description: /Pending: step or play to apply it$/ }),
      ).toBeDefined();
      // Only the pending choice's card.
      expect(cardStatus("Upgrade the database server")).toBeNull();
    });

    it("says only Pending while playing, because the timer applies it", () => {
      render(<ChoicesPanel state={stateAfter(loaded, { type: "play" }, chosen)} onChoose={vi.fn()} />);

      expect(cardStatus("Add a read replica")).toBe("Pending");
      expect(screen.queryByText(/step or play/)).toBeNull();
      // The list below still says when it applies.
      const list = screen.getByRole("list", { name: "Pending" });
      expect(within(list).getByRole("listitem").textContent).toBe("Add a read replica: applies at the next tick");
    });
  });
});
