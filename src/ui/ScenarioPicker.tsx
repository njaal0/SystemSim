// The scenario picker: compact buttons in the top bar, one per built-in
// scenario. They wrap (a grid on a phone, a row from 48em; see App.css), so
// more scenarios need no change here. Picking another scenario loads it at tick 0.
// Picking the one already loaded does nothing, so a stray click cannot wipe
// the run; Reset restarts it.
//
// Each button is described by its scenario's one-line summary, so a screen
// reader hears what a scenario is about before picking it. The summaries are
// `hidden`: aria-describedby still reads hidden elements, and the loaded
// scenario's summary is shown in the intro, so sighted visitors are not shown
// it twice. The same text is the button's tooltip for mouse users.

import type { ScenarioEntry } from "../scenarios/index.ts";

interface ScenarioPickerProps {
  readonly scenarios: readonly ScenarioEntry[];
  /** The id of the loaded scenario, or null before one loads. */
  readonly currentId: string | null;
  readonly onPick: (scenario: ScenarioEntry) => void;
}

export function ScenarioPicker({ scenarios, currentId, onPick }: ScenarioPickerProps) {
  return (
    <section className="app__picker" aria-labelledby="picker-heading">
      <h2 id="picker-heading" className="visually-hidden">
        Scenario
      </h2>
      <ul className="picker" role="list">
        {scenarios.map((scenario) => {
          const summaryId = `scenario-summary-${scenario.id}`;
          return (
            <li key={scenario.id} className="picker__item">
              <button
                type="button"
                className="picker__button"
                aria-pressed={scenario.id === currentId}
                aria-describedby={summaryId}
                title={scenario.summary}
                onClick={() => {
                  if (scenario.id !== currentId) onPick(scenario);
                }}
              >
                {scenario.title}
              </button>
              <p id={summaryId} hidden>
                {scenario.summary}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
