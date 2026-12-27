import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { runScenario, scenarioData } from "../testRuns.ts";
import { rankingWordsIn } from "./rankingWords.ts";
import { RunDebrief, type RunDebriefProps } from "./RunDebrief.tsx";

const replicaRun = runScenario("cold-cache", 300, [{ type: "choose", choiceId: "addReadReplica" }], 30).history;
const noChoiceRun = runScenario("cold-cache", 300).history;

function renderDebrief(props: Partial<RunDebriefProps> = {}) {
  const onClose = vi.fn();
  const view = render(
    <RunDebrief
      open
      onClose={onClose}
      scenarioTitle="Cold cache"
      history={replicaRun}
      scenarioData={scenarioData("cold-cache")}
      {...props}
    />,
  );
  return { ...view, onClose };
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Run summary" });
}

/** The table as rows of cell texts, header row first. */
function tableRows(): string[][] {
  return within(dialog())
    .getAllByRole("row")
    .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
}

describe("RunDebrief", () => {
  it("opens as a dialog named Run summary and moves focus to Close", () => {
    renderDebrief();

    expect(dialog().hasAttribute("open")).toBe(true);
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Close" }));
  });

  it("shows the run next to the no-choice run, row by row", () => {
    renderDebrief();

    expect(tableRows()).toEqual([
      ["", "Your run", "No choices"],
      ["Failed requests", expect.any(String), expect.any(String)],
      ["Ticks over the 500 ms target", expect.stringMatching(/^\d+ of 300 \(\d+%\)$/), expect.stringMatching(/^\d+ of 300 \(\d+%\)$/)],
      ["Highest p99 latency", expect.stringMatching(/ ms$/), expect.stringMatching(/ ms$/)],
      ["Final monthly cost (illustrative)", expect.stringMatching(/^\$[\d,]+ a month$/), expect.stringMatching(/^\$[\d,]+ a month$/)],
    ]);
    // The two runs differ: the replica costs money.
    const cost = tableRows()[4];
    expect(cost?.[1]).not.toBe(cost?.[2]);
  });

  it("lists the choices made with their ticks and written trade-offs", () => {
    renderDebrief();

    const list = within(dialog()).getByRole("list", { name: "Choices you made" });
    expect(within(list).getByText("Tick 30: Add a read replica")).toBeDefined();
    expect(within(list).getByText("It is as big as the database, and costs as much.")).toBeDefined();
  });

  it("with no choices made, says so and shows one column", () => {
    renderDebrief({ history: noChoiceRun });

    expect(within(dialog()).getByText(/You made no choices/)).toBeDefined();
    expect(tableRows()[0]).toEqual(["", "Your run"]);
    expect(within(dialog()).getByText("None.")).toBeDefined();
  });

  it("without scenario data to compare with, says so and shows one column", () => {
    renderDebrief({ scenarioData: undefined });

    expect(within(dialog()).getByText(/could not be run for comparison/)).toBeDefined();
    expect(tableRows()[0]).toEqual(["", "Your run"]);
  });

  it("says the numbers are illustrative and links to the assumptions", () => {
    renderDebrief();

    expect(within(dialog()).getByText(/illustrative and come from a simplified model/)).toBeDefined();
    expect(within(dialog()).getByRole("link", { name: "What the model leaves out" }).getAttribute("href")).toBe("#assumptions");
  });

  it("styles the two runs' columns alike, so nothing marks one run above the other", () => {
    renderDebrief();

    const rows = within(dialog()).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const cells = [...row.querySelectorAll("td")];
      expect(cells).toHaveLength(2);
      for (const cell of cells) {
        // Only the text may differ: no class, inline style, data attribute or wrapper element.
        expect(cell.attributes).toHaveLength(0);
        expect(cell.children).toHaveLength(0);
      }
    }
  });

  it("uses no ranking words", () => {
    renderDebrief();
    expect(rankingWordsIn(dialog().textContent)).toEqual([]);

    renderDebrief({ history: noChoiceRun });
    expect(rankingWordsIn(document.body.textContent)).toEqual([]);
  });

  it("finds ranking words when they are there, so the check above can fail", () => {
    expect(rankingWordsIn("Your run did better. Score: 3")).toEqual(["better", "score"]);
    expect(rankingWordsIn("Worst p99 latency")).toEqual(["worst"]);
    expect(rankingWordsIn("Highest p99 latency")).toEqual([]);
  });

  it("defines failed requests to include those turned away by load shedding", () => {
    renderDebrief();

    expect(within(dialog()).getByText(/including requests turned away by load shedding/)).toBeDefined();
  });

  it("in a scenario that compresses time, says the counts cover the seconds run, not the whole period", () => {
    const growingPains = runScenario("growing-pains", 600).history;
    renderDebrief({
      scenarioTitle: "Growing pains",
      history: growingPains,
      scenarioData: scenarioData("growing-pains"),
      compressedTime: "about 6 months",
    });

    const definitions = within(dialog()).getByText(/^Failed requests are/);
    expect(definitions.textContent).toMatch(
      /In this scenario the 600 ticks stand for about 6 months, and each tick is one second of traffic at that point in time, so these numbers count what happened in those 600 seconds, not over the whole period\.$/,
    );
    expect(rankingWordsIn(dialog().textContent)).toEqual([]);
  });

  it("says nothing about compressed time in a scenario that does not compress it", () => {
    renderDebrief();

    expect(within(dialog()).queryByText(/stand for/)).toBeNull();
  });

  it("the assumptions link closes the dialog and tells the parent", () => {
    const onOpenAssumptions = vi.fn();
    const { onClose } = renderDebrief({ onOpenAssumptions });

    fireEvent.click(within(dialog()).getByRole("link", { name: "What the model leaves out" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenAssumptions).toHaveBeenCalledTimes(1);
  });

  it("closes with the Close button and with Escape, telling the parent each time", () => {
    const { onClose, rerender } = renderDebrief();

    fireEvent.click(within(dialog()).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    const props = { onClose, scenarioTitle: "Cold cache", history: replicaRun, scenarioData: scenarioData("cold-cache") };
    rerender(<RunDebrief open={false} {...props} />);
    rerender(<RunDebrief open {...props} />);
    fireEvent.keyDown(within(dialog()).getByRole("button", { name: "Close" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
