import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { EventLog } from "./EventLog.tsx";
import type { LogEntry } from "./playback/index.ts";

// Notes come only from choices, which have no UI until step 3, so EventLog is
// given them directly.
describe("EventLog", () => {
  const events: LogEntry[] = [
    { tick: 60, kind: "incident", text: "The cache server crashes" },
    { tick: 70, kind: "choice", text: "Add a cache" },
    { tick: 70, kind: "note", text: "Users may see stale data for up to the cache's expiry time." },
  ];

  it("lists notes with the other events, newest first", () => {
    render(<EventLog events={events} />);

    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Tick 70noteUsers may see stale data for up to the cache's expiry time.",
      "Tick 70choiceAdd a cache",
      "Tick 60incidentThe cache server crashes",
    ]);
  });

  it("announces the latest incident or choice, never a note", () => {
    const { container } = render(<EventLog events={events} />);

    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("Tick 70, choice: Add a cache");
  });

  it("says when an incident changed nothing, in the list and when announced", () => {
    const { container } = render(
      <EventLog
        events={[
          { tick: 61, kind: "choice", text: "Restart the cache" },
          { tick: 120, kind: "incident", text: "The cache server is back, but empty", noEffect: true },
        ]}
      />,
    );

    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items[0]?.textContent).toBe(
      'Tick 120incident"The cache server is back, but empty" changed nothing: it had already happened',
    );
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      'Tick 120, incident: "The cache server is back, but empty" changed nothing: it had already happened',
    );
  });
});
