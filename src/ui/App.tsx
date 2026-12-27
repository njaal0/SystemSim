// The app shell: header, scenario picker and intro, playback controls, the
// architecture diagram, the choices, the event log and the graphs, all fed
// from one usePlayback state. Cold cache loads on start, because it goes
// wrong fastest.

import { ArchitectureDiagram } from "./diagram/ArchitectureDiagram.tsx";
import { MetricsCharts } from "./charts/MetricsCharts.tsx";
import { ChoicesPanel } from "./ChoicesPanel.tsx";
import { Controls } from "./Controls.tsx";
import { EventLog } from "./EventLog.tsx";
import { usePlayback } from "./playback/index.ts";
import { ScenarioIntro } from "./ScenarioIntro.tsx";
import { ScenarioPicker } from "./ScenarioPicker.tsx";
import { getScenario, scenarios } from "../scenarios/index.ts";
import "./tokens.css";
import "./App.css";

export const SOURCE_URL = "https://github.com/njaal0/SystemSim";
export const WEBSITE_URL = "https://njaalnordal.no";

export function App() {
  const playback = usePlayback(scenarios[0]?.data);
  const { state } = playback;
  const { scenario, simState, history } = state;
  const entry = scenario === null ? undefined : getScenario(scenario.id);

  const timeLabel =
    scenario?.compressedTime === undefined
      ? undefined
      : `Ticks (${String(scenario.durationTicks)} = ${scenario.compressedTime})`;

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">SystemSim</h1>
        <p className="app__tagline">See how software systems behave under load, failure and growth.</p>
        <nav className="app__links" aria-label="About">
          <a href={SOURCE_URL}>Source on GitHub</a>
          <a href={WEBSITE_URL}>Njål Nordal</a>
        </nav>
      </header>

      <main className="app__main">
        <ScenarioPicker
          scenarios={scenarios}
          currentId={scenario?.id ?? null}
          // The picker ignores the scenario already loaded, so this only ever loads another one.
          onPick={(picked) => {
            playback.load(picked.data);
          }}
        />

        {entry !== undefined && <ScenarioIntro title={entry.title} intro={entry.intro} />}

        <Controls
          state={state}
          onPlay={playback.play}
          onPause={playback.pause}
          onStep={playback.stepOnce}
          onReset={playback.reset}
          onSpeed={playback.setSpeed}
        />

        <section className="app__panel app__diagram" aria-labelledby="diagram-heading">
          <h2 id="diagram-heading">Architecture</h2>
          {simState !== null && <ArchitectureDiagram state={simState} metrics={history.at(-1)} />}
        </section>

        <ChoicesPanel state={state} onChoose={playback.choose} />

        <EventLog events={state.events} />

        <section className="app__panel app__metrics" aria-labelledby="metrics-heading">
          <h2 id="metrics-heading">Metrics</h2>
          {timeLabel === undefined ? (
            <MetricsCharts history={history} />
          ) : (
            <MetricsCharts history={history} timeLabel={timeLabel} />
          )}
        </section>
      </main>
    </div>
  );
}
