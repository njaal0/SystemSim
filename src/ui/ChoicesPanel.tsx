// The scenario's choices: one button per choice, what is pending, and the
// choices made so far with their ticks.
//
// A choice never moves time (ADR 0005). Clicking queues it in the playback
// state's `pendingActions`, and the next tick applies it: the next timer
// firing while playing, the next step while paused. So the panel says so,
// and while paused (or before the first tick) it adds how to apply it.
//
// Choices can be made while ready, playing or paused. When idle or finished,
// every button is disabled. A choice the engine reports as unavailable is
// disabled too, with "Not available now". A choice that is already pending
// is disabled with "Pending", so a double-click or a second click while
// paused cannot queue it twice (the engine would refuse the second one and
// log it as rejected). All of these use aria-disabled (softDisabled.ts),
// because a choice can become disabled while focused.
//
// When nothing is loaded (status "idle", e.g. after a failed load) the panel
// says so instead of claiming the scenario offers no choices.
//
// "Choices made" comes from the event log's "choice" entries: the engine
// emits one per applied choice, with the choice's label as its text and the
// tick it applied in. A choice the engine refused is a "rejected" entry, so
// it is not listed here.
//
// A visually hidden, always-rendered role="status" sentence confirms a click
// to screen readers without the focus moving, e.g. "Add a cache will apply
// at the next tick." It names only the latest pending choice, so a change
// does not re-read the whole list. The visible pending list is outside it.

import type { PlaybackState } from "./playback/index.ts";
import { softDisabled } from "./softDisabled.ts";

export interface ChoicesPanelProps {
  readonly state: PlaybackState;
  readonly onChoose: (choiceId: string) => void;
}

export function ChoicesPanel({ state, onChoose }: ChoicesPanelProps) {
  const { status, choices, pendingActions, events } = state;
  const canChoose = status === "ready" || status === "playing" || status === "paused";

  const labels = new Map(choices.map((choice) => [choice.id, choice.label]));
  const pendingIds = pendingActions.flatMap((action) => (action.type === "choose" ? [action.choiceId] : []));
  const pendingSet = new Set(pendingIds);
  const pending = pendingIds.map((id) => labels.get(id) ?? id);
  const latestPending = pending.at(-1);
  const made = events.filter((entry) => entry.kind === "choice");

  return (
    <section className="app__panel app__choices" aria-labelledby="choices-heading">
      <h2 id="choices-heading">Your choices</h2>
      {status === "idle" ? (
        <p className="choices__empty">No scenario is loaded.</p>
      ) : choices.length === 0 ? (
        <p className="choices__empty">This scenario offers no choices.</p>
      ) : (
        <ul className="choices" role="list">
          {choices.map((choice) => {
            const descriptionId = `choice-description-${choice.id}`;
            const statusId = `choice-status-${choice.id}`;
            const isPending = pendingSet.has(choice.id);
            // Pending wins: once applied, the engine decides availability again.
            const statusText = isPending ? "Pending" : choice.available ? undefined : "Not available now";
            return (
              <li key={choice.id} className="choices__item">
                <button
                  type="button"
                  className="choices__button"
                  aria-describedby={statusText === undefined ? descriptionId : `${descriptionId} ${statusId}`}
                  {...softDisabled(!canChoose || !choice.available || isPending, () => {
                    onChoose(choice.id);
                  })}
                >
                  {choice.label}
                </button>
                <p id={descriptionId} className="choices__description">
                  {choice.description}
                </p>
                {statusText !== undefined && (
                  <p id={statusId} className="choices__status">
                    {statusText}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <p className="visually-hidden" role="status">
        {latestPending === undefined ? "" : `${latestPending} will apply at the next tick.`}
      </p>
      {pending.length > 0 && (
        <div className="choices__pending">
          <h3 id="choices-pending-heading" className="choices__subheading">
            Pending
          </h3>
          <ul className="choices__list" role="list" aria-labelledby="choices-pending-heading">
            {pending.map((label, index) => (
              <li key={index}>{label}: applies at the next tick</li>
            ))}
          </ul>
          {status !== "playing" && <p className="choices__hint">Step or play to apply {pending.length === 1 ? "it" : "them"}.</p>}
        </div>
      )}

      <h3 id="choices-made-heading" className="choices__subheading">
        Choices made
      </h3>
      {made.length === 0 ? (
        <p className="choices__empty">None yet.</p>
      ) : (
        <ol className="choices__list" role="list" aria-labelledby="choices-made-heading">
          {made.map((entry, index) => (
            <li key={index}>
              Tick {entry.tick}: {entry.text}
            </li>
          ))}
        </ol>
      )}
      {status === "finished" && <p className="choices__hint">The run has finished. Reset to run it again.</p>}
    </section>
  );
}
