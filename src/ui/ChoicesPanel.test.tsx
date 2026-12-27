import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ChoicesPanel } from "./ChoicesPanel.tsx";
import { initialPlaybackState } from "./playback/index.ts";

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
});
