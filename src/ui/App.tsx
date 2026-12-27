// The app shell, laid out like an observability console: a top bar (brand,
// tagline, scenario switch, links, theme switch), then the scenario intro,
// the playback toolbar, the architecture diagram with the choices beside it,
// the live stat tiles, the event log and the graphs, all fed from one
// usePlayback state. App.css places them. Cold cache loads on start, because
// it goes wrong fastest.
//
// The run summary (debrief/RunDebrief.tsx) opens by itself when a run
// finishes, and "Show run summary" in the controls reopens it. It exists
// only while the run is finished, so reset and loading a scenario close and
// clear it. Its open state is UI state, not playback state, so it lives here
// rather than in the reducer: `debriefOpen` follows the status (open on
// entering "finished", closed on leaving it), and closing it in between
// returns focus to "Show run summary". Leaving for the assumptions page also
// closes it, in the same render that shows the page: the summary unmounts
// with that view, and the dialog's own close event may come after the hash
// change, or not at all for the browser's back and forward buttons, so it
// cannot be relied on to clear the flag.
//
// The assumptions page (assumptions/AssumptionsPage.tsx) replaces the
// simulator while the URL's hash is #assumptions (view.ts). usePlayback stays
// here, above both views, so going back finds the run as it was. Playback
// pauses when the page opens, so the run does not go on unseen. On the way
// back, focus returns to the link that opened the page ("Show run summary"
// for the run summary's link), or to the header's link if the page was
// reached another way, such as the browser's back and forward buttons.
// The page sets its own document.title, and the simulator gets back the
// title the document started with (index.html's).
// ADR 0005 decision 9.
//
// The theme (theme.ts) also lives here: the header's toggle changes it, and
// the graphs take it as a prop, because they draw on a canvas and cannot
// follow the CSS custom properties by themselves.

import { useEffect, useRef, useState } from "react";

import { AssumptionsPage } from "./assumptions/AssumptionsPage.tsx";
import { ArchitectureDiagram } from "./diagram/ArchitectureDiagram.tsx";
import { MetricsCharts } from "./charts/MetricsCharts.tsx";
import { ChoicesPanel } from "./ChoicesPanel.tsx";
import { Controls } from "./Controls.tsx";
import { RunDebrief } from "./debrief/RunDebrief.tsx";
import { EventLog } from "./EventLog.tsx";
import { usePlayback } from "./playback/index.ts";
import { ScenarioIntro } from "./ScenarioIntro.tsx";
import { ScenarioPicker } from "./ScenarioPicker.tsx";
import { StatTiles } from "./stats/StatTiles.tsx";
import { useTheme } from "./theme.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { ASSUMPTIONS_HASH, useView } from "./view.ts";
import { getScenario, LATENCY_TARGET_MS, scenarios } from "../scenarios/index.ts";
import "./tokens.css";
import "./App.css";

export const SOURCE_URL = "https://github.com/njaal0/SystemSim";
export const WEBSITE_URL = "https://njaalnordal.no";

export const ASSUMPTIONS_TITLE = "Assumptions · SystemSim";

/** Where focus goes when the visitor comes back from the assumptions page. */
type ReturnTarget = "header" | "intro" | "summary";

export function App() {
  const playback = usePlayback(scenarios[0]?.data);
  const [theme, setTheme] = useTheme();
  const { state } = playback;
  const { scenario, simState, history, status } = state;
  const entry = scenario === null ? undefined : getScenario(scenario.id);
  const finished = status === "finished";

  const [debriefOpen, setDebriefOpen] = useState(false);
  const summaryButtonRef = useRef<HTMLButtonElement>(null);
  // Follow status changes during render (React's pattern for state that
  // depends on a change in props or state), so the debrief opens in the same
  // render that shows the run finished.
  const [seenStatus, setSeenStatus] = useState(status);
  if (status !== seenStatus) {
    setSeenStatus(status);
    setDebriefOpen(status === "finished");
  }

  const view = useView();
  // Same render-time pattern: opening the assumptions page closes the
  // summary, however the page was reached (see the comment at the top).
  const [seenView, setSeenView] = useState(view);
  if (view !== seenView) {
    setSeenView(view);
    if (view === "assumptions") setDebriefOpen(false);
  }

  // The title the document started with, restored on the simulator.
  const [startTitle] = useState(() => document.title);
  const { pause } = playback;
  const headerLinkRef = useRef<HTMLAnchorElement>(null);
  const introLinkRef = useRef<HTMLAnchorElement>(null);
  const returnTarget = useRef<ReturnTarget>("header");
  const previousView = useRef(view);
  useEffect(() => {
    document.title = view === "assumptions" ? ASSUMPTIONS_TITLE : startTitle;
    if (view === "assumptions") {
      pause();
    } else if (previousView.current === "assumptions") {
      const target =
        returnTarget.current === "intro"
          ? introLinkRef.current
          : returnTarget.current === "summary"
            ? summaryButtonRef.current
            : null;
      (target ?? headerLinkRef.current)?.focus();
      returnTarget.current = "header";
    }
    previousView.current = view;
  }, [view, pause, startTitle]);

  const timeLabel =
    scenario?.compressedTime === undefined
      ? undefined
      : `Ticks (${String(scenario.durationTicks)} = ${scenario.compressedTime})`;

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">SystemSim</h1>
        <p className="app__tagline">See how software systems behave under load, failure and growth.</p>
        {/* Only on the simulator: picking a scenario on the assumptions page would reset the run unseen. */}
        {view === "simulator" && (
          <ScenarioPicker
            scenarios={scenarios}
            currentId={scenario?.id ?? null}
            // The picker ignores the scenario already loaded, so this only ever loads another one.
            onPick={(picked) => {
              playback.load(picked.data);
            }}
          />
        )}
        <nav className="app__links" aria-label="About">
          <a
            ref={headerLinkRef}
            href={ASSUMPTIONS_HASH}
            aria-current={view === "assumptions" ? "page" : undefined}
            onClick={() => {
              returnTarget.current = "header";
            }}
          >
            Assumptions
          </a>
          <a href={SOURCE_URL}>Source on GitHub</a>
          <a href={WEBSITE_URL}>Njål Nordal</a>
        </nav>
        <ThemeToggle theme={theme} onChange={setTheme} />
      </header>

      {view === "assumptions" ? (
        <AssumptionsPage />
      ) : (
        <main className="app__main">
          {entry !== undefined && (
            <ScenarioIntro
              title={entry.title}
              summary={entry.summary}
              intro={entry.intro}
              assumptionsLinkRef={introLinkRef}
              onOpenAssumptions={() => {
                returnTarget.current = "intro";
              }}
            />
          )}

          <Controls
            state={state}
            onPlay={playback.play}
            onPause={playback.pause}
            onStep={playback.stepOnce}
            onReset={playback.reset}
            onSpeed={playback.setSpeed}
            onShowSummary={() => {
              setDebriefOpen(true);
            }}
            summaryButtonRef={summaryButtonRef}
          />

          <section className="app__panel app__diagram" aria-labelledby="diagram-heading">
            <h2 id="diagram-heading" className="caps-label">
              Architecture
            </h2>
            {simState !== null && <ArchitectureDiagram state={simState} metrics={history.at(-1)} />}
          </section>

          <ChoicesPanel state={state} onChoose={playback.choose} />

          <StatTiles latest={history.at(-1)} latencyTargetMs={LATENCY_TARGET_MS} />

          <EventLog events={state.events} />

          <section className="app__metrics" aria-labelledby="metrics-heading">
            <h2 id="metrics-heading" className="caps-label">
              Metrics
            </h2>
            {timeLabel === undefined ? (
              <MetricsCharts history={history} theme={theme} />
            ) : (
              <MetricsCharts history={history} timeLabel={timeLabel} theme={theme} />
            )}
          </section>
        </main>
      )}

      {view === "simulator" && finished && scenario !== null && (
        <RunDebrief
          open={debriefOpen}
          onClose={() => {
            setDebriefOpen(false);
            summaryButtonRef.current?.focus();
          }}
          scenarioTitle={scenario.title}
          history={history}
          scenarioData={entry?.data}
          compressedTime={scenario.compressedTime}
          onOpenAssumptions={() => {
            returnTarget.current = "summary";
          }}
        />
      )}
    </div>
  );
}
