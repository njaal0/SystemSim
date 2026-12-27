# Build step 3: Growing pains in the UI

Goal: a visitor can play Growing pains, read what is going on, make scaling choices while it runs, and see what each choice does to latency, errors and cost. Choices work the same way in every scenario, so Cold cache gets its choices too; its story and extra choices are step 4.

It stays a simulator, not a game: no score and no "solved". The visitor sees consequences, and the debrief (a later step) compares them.

Every task ends with `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` passing.

## Done when

- Each scenario has a short intro: what the app is, what is about to happen, what to watch, the time compression, and that the numbers are illustrative.
- A choices panel lists the scenario's choices with their label and description. A choice that is not available now is shown as such, with no click effect.
- Clicking a choice queues it. The panel says it applies at the next tick, both while playing and while paused. When it applies, the event log shows the choice and its notes, the graphs get a marker, and the panel lists it as made, with its tick.
- The diagram shows what a choice changed: a cache appears between the app servers and the database, and the number of app servers or database cores goes up.
- In Growing pains, an App-level test shows that adding app servers leaves the database overloaded, and that adding a cache, early or once the database is already overloaded, brings it below 100%.
- The roadmap in CLAUDE.md includes the visual design pass before the site goes public.

## Tasks

| # | Task | Acceptance criteria |
|---|---|---|
| 1 | **Intros and the choices panel.** Intro text per scenario in `src/scenarios/index.ts` (UI text, so it stays out of the engine's scenario format). An intro panel and a choices panel in `src/ui/`, wired to `usePlayback`'s `choose`. | Each scenario has an intro (test). The choices panel shows label, description and availability, queues on click, shows pending and made choices with ticks. App-level tests through the real engine, as listed above. |
| 2 | **Capacity in the diagram.** Each node shows its main capacity setting from the simulation state: app servers' count, database cores, the cache's hit rate and warmth. | Component tests: the counts go up after `addAppServer` and `upgradeDatabase`; a new cache node appears after `addCache`, starting cold. |
| 3 | **Docs.** CLAUDE.md (status, roadmap with the design pass, the UI table), step 3 marked done. | CLAUDE.md matches the code. |

**Order:** tasks 1 and 2 touch different folders and run in parallel; task 3 last.

**Not in step 3:** new choices or a new Cold cache story (step 4), the debrief and assumptions page (step 5), undoing a choice (the engine has no "remove" choices).
