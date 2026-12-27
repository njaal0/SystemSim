// The debrief at the end of a run: the visitor's run next to the same
// scenario played with no choices, and the written trade-offs of each choice
// made.
//
// It is a simulator, not a game (CLAUDE.md), so the debrief shows
// consequences side by side and never ranks them: no score, no verdict, no
// differences, arrows or green and red. The same neutral colours for both
// columns. RunDebrief.test.tsx checks the text for ranking words.
//
// A native <dialog> opened with showModal(): the browser puts it above the
// page without moving the diagram, makes the rest of the page inert, traps
// focus inside and closes it on Escape. Every way of closing (the Close
// button, Escape) goes through the dialog's "close" event, which calls
// onClose, so the parent's `open` state cannot drift from the dialog's.
// When it opens, focus moves to the Close button, the first control. The
// parent decides where focus goes when it closes.
//
// If the visitor made no choices, their run is the no-choice run (the engine
// is deterministic), so there is one column and a sentence saying why, and
// the comparison run is not computed.
//
// In a scenario that compresses time (Growing pains: 600 ticks for about 6
// months), each tick is one second of traffic sampled at that point, so the
// counts cover those seconds, not the whole period. The definitions say so.
//
// "What the model leaves out" goes to the assumptions page (#assumptions).
// It closes the dialog first, so the page is not left inert behind it, and
// then lets the link navigate.

import { useEffect, useMemo, useRef } from "react";

import type { TickMetrics } from "../../engine/index.ts";
import { LATENCY_TARGET_MS } from "../../scenarios/index.ts";
import { formatCount } from "../format.ts";
import { ASSUMPTIONS_HASH } from "../view.ts";
import { noChoiceSummary } from "./baseline.ts";
import { formatHighestP99, formatMonthlyCost, formatTicksOverTarget } from "./format.ts";
import { summariseRun, type RunSummary } from "./summary.ts";
import "./RunDebrief.css";

export interface RunDebriefProps {
  readonly open: boolean;
  /** Called after the dialog has closed, by its button or by Escape. */
  readonly onClose: () => void;
  readonly scenarioTitle: string;
  /** The finished run's metrics, one per tick. */
  readonly history: readonly TickMetrics[];
  /** The scenario's data, to play it again with no choices; undefined if not known. */
  readonly scenarioData: unknown;
  /** The real time the run's ticks stand for, e.g. "about 6 months", if the scenario compresses time. */
  readonly compressedTime?: string | undefined;
  /** Called when the visitor follows the link to the assumptions page, after the dialog has closed. */
  readonly onOpenAssumptions?: () => void;
}

interface Row {
  readonly label: string;
  readonly value: (summary: RunSummary) => string;
}

const ROWS: readonly Row[] = [
  { label: "Failed requests", value: (summary) => formatCount(summary.failedRequests) },
  { label: `Ticks over the ${String(LATENCY_TARGET_MS)} ms target`, value: formatTicksOverTarget },
  { label: "Highest p99 latency", value: formatHighestP99 },
  { label: "Final monthly cost (illustrative)", value: formatMonthlyCost },
];

export function RunDebrief({
  open,
  onClose,
  scenarioTitle,
  history,
  scenarioData,
  compressedTime,
  onOpenAssumptions,
}: RunDebriefProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const yours = useMemo(() => summariseRun(history, LATENCY_TARGET_MS), [history]);
  const madeChoices = yours.choices.length > 0;
  // Computed the first time a debrief with choices renders, then memoised per scenario (baseline.ts).
  const noChoices = useMemo(
    () => (madeChoices ? noChoiceSummary(scenarioData, LATENCY_TARGET_MS) : null),
    [madeChoices, scenarioData],
  );

  // No cleanup that closes the dialog: under StrictMode the effect runs
  // twice, and closing in between would fire "close" and tell the parent the
  // visitor closed it. The `open` checks make both calls safe to repeat.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      dialog.showModal();
      closeRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const columns: { name: string; summary: RunSummary }[] = [{ name: "Your run", summary: yours }];
  if (noChoices !== null) columns.push({ name: "No choices", summary: noChoices });

  return (
    <dialog ref={dialogRef} className="debrief" aria-labelledby="debrief-heading" onClose={onClose}>
      <div className="debrief__header">
        <h2 id="debrief-heading">Run summary</h2>
        <button
          ref={closeRef}
          type="button"
          onClick={() => {
            dialogRef.current?.close();
          }}
        >
          Close
        </button>
      </div>

      <p className="debrief__intro">
        {scenarioTitle}, {formatCount(yours.ticks)} ticks.{" "}
        {!madeChoices
          ? "You made no choices, so your run is the scenario as it plays with no choices."
          : noChoices === null
            ? "The same scenario with no choices could not be run for comparison."
            : "Your run next to the same scenario played with no choices."}
      </p>

      <div className="debrief__table-wrap">
        <table className="debrief__table">
          <caption className="visually-hidden">
            {columns.map((column) => column.name).join(" and ")}: {scenarioTitle}
          </caption>
          <thead>
            <tr>
              <td />
              {columns.map((column) => (
                <th key={column.name} scope="col">
                  {column.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {columns.map((column) => (
                  <td key={column.name}>{row.value(column.summary)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="debrief__definitions">
        Failed requests are those that failed and were not retried, including requests turned away by load
        shedding, added up over the ticks, each one second of traffic. A tick counts as over the target when its p99
        latency was above {LATENCY_TARGET_MS} ms, or when requests came in and none completed. The highest p99 is
        over the ticks where requests completed.
        {compressedTime !== undefined &&
          ` In this scenario the ${formatCount(yours.ticks)} ticks stand for ${compressedTime}, and each tick is one ` +
            `second of traffic at that point in time, so these numbers count what happened in those ` +
            `${formatCount(yours.ticks)} seconds, not over the whole period.`}
      </p>

      <h3 id="debrief-choices-heading" className="debrief__subheading">
        Choices you made
      </h3>
      {madeChoices ? (
        <ol className="debrief__choices" role="list" aria-labelledby="debrief-choices-heading">
          {yours.choices.map((choice, index) => (
            <li key={index} className="debrief__choice">
              <p className="debrief__choice-label">
                Tick {choice.tick}: {choice.label}
              </p>
              {choice.notes.length > 0 && (
                <ul className="debrief__notes">
                  {choice.notes.map((note, noteIndex) => (
                    <li key={noteIndex}>{note}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="debrief__empty">None.</p>
      )}

      <p className="debrief__accuracy">
        The numbers are illustrative and come from a simplified model of the system.{" "}
        <a
          href={ASSUMPTIONS_HASH}
          onClick={() => {
            dialogRef.current?.close();
            onOpenAssumptions?.();
          }}
        >
          What the model leaves out
        </a>
      </p>
    </dialog>
  );
}
