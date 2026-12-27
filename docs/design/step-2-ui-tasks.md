# Build step 2: diagram and graphs

Goal: open the page, pick a scenario and watch it run. An architecture diagram and live graphs show what happens to latency, errors, throughput and cost. Making choices is step 3; step 2 only plays a scenario.

Every task ends with `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` passing.

## Done when

- `npm run dev` shows a scenario picker (Cold cache first), playback controls, the diagram and the graphs.
- Play runs at 3 ticks per second (`ASSUMED_TICKS_PER_SECOND`). Pause, a speed control, reset and the finished state all work. Switching scenarios starts the new one from tick 0.
- The diagram shows every node and edge of the current graph, updates every tick, and shows each node's health and load. In Cold cache, the cache going down at tick 60 is visible in the diagram.
- Four graphs: end-to-end latency (p50 and p99) with a line at the 500 ms target, error rate, throughput (offered, completed, failed) and illustrative monthly cost. Incidents are marked on the time axis.
- Incidents and notes appear in an event log as they happen.
- The page stays usable at a phone width of 375 px: panels stack and the page never scrolls sideways. The diagram may scroll inside its own panel, so its text stays readable.
- The UI imports only `src/engine/index.ts` and `src/scenarios/`. The boundary lint passes.
- The logic behind the views (playback, layout, graph data) has unit tests. The components have Testing Library tests in jsdom.

## Tasks

| # | Task | Acceptance criteria |
|---|---|---|
| 1 | **Setup.** Add `uplot`, plus the dev dependencies `@testing-library/react` and `jsdom`. Run UI tests in jsdom and engine tests in Node. | A smoke test renders `App` in jsdom. Engine tests still run in Node, without DOM globals. All four scripts pass. |
| 2 | **Playback** (`src/ui/playback/`). A pure reducer over `handle()`: load, step, reset, play/pause, speed, finished and errors. It keeps the metrics history for the graphs. A React hook drives it with a timer that tests can replace. Write ADR 0005 on UI state and playback. | Reducer tests: load gives tick 0 and an empty history; each step adds one entry; reset returns to tick 0; it stops when finished; an engine error is shown, not thrown. Hook tests with fake timers: 3 ticks per second at 1×, faster at higher speeds, nothing while paused. |
| 3 | **Diagram** (`src/ui/diagram/`). A pure layout function (columns by depth from the entry, rows within a column), plus an SVG component. Nodes show type, health, utilisation and arrivals; edges show the flow. | Layout tests: the entry is in the leftmost column, every edge points rightwards, and a newly added node gets a place. Component tests: one element per node and edge, a down node looks different from an up one, utilisation above 100% is flagged. |
| 4 | **Graphs** (`src/ui/charts/`). Pure functions that turn the metrics history into uPlot series, plus a small uPlot wrapper component that resizes with its container. | Data tests: series lengths match the history; the latency target line is constant at 500 ms; incident ticks are extracted. Component test: the wrapper creates and destroys a chart without leaking (uPlot mocked where jsdom lacks canvas). |
| 5 | **App shell.** Header with the title, a link to the source on GitHub and a link to Njål's website (https://njaalnordal.no). Scenario picker, controls, diagram, graphs and event log, laid out for desktop and stacking on narrow screens. | Component tests: switching scenarios resets to tick 0; controls are labelled buttons; events appear in the log. The CSS stacks the panels below 768 px. A manual check of `npm run dev` at desktop and phone widths. |
| 6 | **Docs.** Update CLAUDE.md (structure, status, commands) and the README's short description. | CLAUDE.md describes `src/ui/` as built; step 2 is marked done. |

**Order:** 1 → (2, 3, 4) → 5 → 6. Tasks 2, 3 and 4 touch different folders and can run in parallel.

**Not in step 2:** choice buttons and scenario intros (step 3), the debrief and the assumptions page (step 5), a Web Worker (not needed until stepping is slow enough to notice).
