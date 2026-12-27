// The app shell: header, scenario picker, playback controls, the architecture
// diagram, the event log and the graphs, all fed from one usePlayback state.
// Cold cache loads on start, because it goes wrong fastest.

import { ArchitectureDiagram } from "./diagram/ArchitectureDiagram.tsx";
import { MetricsCharts } from "./charts/MetricsCharts.tsx";
import { Controls } from "./Controls.tsx";
import { EventLog } from "./EventLog.tsx";
import { usePlayback } from "./playback/index.ts";
import { ScenarioPicker } from "./ScenarioPicker.tsx";
import { scenarios } from "../scenarios/index.ts";
import "./App.css";

export const SOURCE_URL = "https://github.com/njaal0/SystemSim";
export const WEBSITE_URL = "https://njaalnordal.no";

export function App() {
  const playback = usePlayback(scenarios[0]?.data);
  const { state } = playback;
  const { scenario, simState, history } = state;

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
          onPick={(entry) => {
            // Picking the loaded scenario again does nothing: Reset restarts it.
            if (entry.id !== scenario?.id) playback.load(entry.data);
          }}
        />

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
