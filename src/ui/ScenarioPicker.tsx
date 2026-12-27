// The scenario picker: one button per built-in scenario, with its summary.
// Picking another scenario loads it at tick 0. Picking the one already loaded
// does nothing, so a stray click cannot wipe the run; Reset restarts it.

import type { ScenarioEntry } from "../scenarios/index.ts";

export interface ScenarioPickerProps {
  readonly scenarios: readonly ScenarioEntry[];
  /** The id of the loaded scenario, or null before one loads. */
  readonly currentId: string | null;
  readonly onPick: (scenario: ScenarioEntry) => void;
}

export function ScenarioPicker({ scenarios, currentId, onPick }: ScenarioPickerProps) {
  return (
    <section className="app__panel app__picker" aria-labelledby="picker-heading">
      <h2 id="picker-heading">Scenario</h2>
      <ul className="picker">
        {scenarios.map((scenario) => {
          const summaryId = `scenario-summary-${scenario.id}`;
          return (
            <li key={scenario.id} className="picker__item">
              <button
                type="button"
                className="picker__button"
                aria-pressed={scenario.id === currentId}
                aria-describedby={summaryId}
                onClick={() => {
                  if (scenario.id !== currentId) onPick(scenario);
                }}
              >
                {scenario.title}
              </button>
              <p id={summaryId} className="picker__summary">
                {scenario.summary}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
