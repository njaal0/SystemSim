# SystemSim: project context

*See how software systems behave under load, failure and growth.*

This is the starting point for anyone working on the codebase, person or agent. It covers why the project exists, the rules it follows, how the code is organised and what comes next. Details live in `docs/`; this file points to them rather than repeating them.

**Owner:** Njål Nordal. **Repo and URL name:** `systemsim`.

## Why it exists

SystemSim is a browser-based simulator. The user picks a scenario, watches a system under load, changes the architecture and sees what happens to latency, errors, throughput and cost.

It is a portfolio project. It shows recruiters and companies what Njål knows about system development, so the code, tests and documentation are judged along with the product.

- **Website and CV visitors** land in the running simulator. The link must be short, stable and readable in print, so it is a subdomain of Njål's website, njaalnordal.no: `systemsim.njaalnordal.no`, served by GitHub Pages (ADR 0001).
- **GitHub visitors** land on the README. It opens with a one-line description, a screenshot and the live link, then explains purpose, architecture and trade-offs.
- **The simulator** links back to the source code and to Njål's website (https://njaalnordal.no).

## Fixed requirements

Raise a concern rather than quietly changing these.

1. It is a **pure simulator, not a game**: no scores, winning, currency, or random events for drama.
2. It is **educational**.
3. Choices have **consequences that could happen in real life**.
4. It has **scenarios** covering number of users, incidents and scaling choices.
5. It **starts small but can grow into a large project**: invest in boundaries that are expensive to change later, and leave everything else until it is needed.

## Working principles

- **Njål must be able to explain every important part in an interview.** Prefer readable code over clever code. Record significant decisions as short ADRs in `docs/adr/`.
- **Keep the architecture simple, with clean boundaries.** Prepare for growth through interfaces, not infrastructure. A project about scaling trade-offs should not be over-engineered itself.
- **Be honest about accuracy.** Capacities and prices are illustrative unless they have a source. Effects the engine cannot measure honestly (stale data, operational complexity) are shown as written notes, never as invented scores. Known simplifications are listed in ADR 0002 and ADR 0004 and on the in-app assumptions page (`#assumptions`). A test checks the page: each simplification in ADR 0002's list needs exactly one entry on the page, and each named consequence in ADR 0004 must be marked as covered or not relevant to visitors.
- **Wait until there is a real need** for a backend, accounts, Web Workers or WebAssembly, a plugin system, per-request simulation or more repos.

## Stack

Strict TypeScript, React with Vite, Vitest with Testing Library (UI tests run in jsdom, everything else in Node), Playwright with Chromium for browser tests and the README screenshots, ESLint (flat config), zod for runtime validation. SVG for the architecture diagram and uPlot for graphs. Plain CSS with one set of design tokens (`src/ui/tokens.css`, colours from `src/ui/tokens.ts`), in a dark palette (the default) and a light one with the same keys. Deployed as a static site on GitHub Pages. The UI is in English. See ADR 0001.

```sh
npm ci
npm run dev          # Vite dev server
npm test             # Vitest
npm run e2e          # Playwright browser tests against the production build (first time: npx playwright install chromium)
npm run screenshots  # README screenshots (docs/screenshots/) and the share image (public/og-image.png); run by hand when the look changes
npm run typecheck    # tsc -b over every project
npm run lint         # ESLint, including the module-boundary rules
npm run build
```

CI (`.github/workflows/ci.yml`) runs `npm ci`, typecheck, lint, test and build, and the browser tests in a second job, on every push to any branch and on every pull request. `.github/workflows/deploy.yml` deploys every push to `main` to GitHub Pages.

## Architecture

```
src/
  engine/     pure TypeScript simulation: no DOM, no React, deterministic
  scenarios/  scenario data (JSON) and their tests
  ui/         React app: playback, diagram, graphs, run summary, assumptions page, page shell
tests/        cross-module checks: boundaries, simulation genericity, share metadata in index.html
e2e/          Playwright browser tests (smoke, layout, theme), black-box through the page
scripts/      screenshots.ts, run by `npm run screenshots` (its own Playwright config)
public/       favicon, share image (og-image.png) and CNAME, copied into the build
```

**Boundaries (ADR 0003).** `ui → engine`, `ui → scenarios` and `scenarios → engine`, nothing else. Other modules import the engine only through `src/engine/index.ts`. ESLint enforces this, and the engine has its own tsconfig with no DOM lib. `tests/boundaries.test.ts` proves the rules work.

**Determinism (ADR 0002).** The engine bans `Math.random`, `Date`, `performance`, `globalThis` and `crypto`. The same scenario and the same actions always give the same results.

**Inside the engine:**

| Path | Role |
|---|---|
| `index.ts` | The only public door: `handle`, its limits and the public types |
| `api.ts` | `handle(engine, command) → { engine, events }`: the pure message API the UI uses. It never throws, so it can move into a Web Worker |
| `session.ts` | Binds the choices registry to the core |
| `queueing.ts` | M/M/c (Erlang C) maths, the fluid backlog, timeouts (ADR 0002) |
| `scenario/` | The versioned scenario format: zod schema, graph checks, migrations, size limits (`limits.ts`), request classes on edges (`edgeClasses.ts`) |
| `components/` | One `ComponentType` contract and a single registry: load balancer (which can shed a share of reads), app server, cache, database, read replica |
| `simulation/` | The core: per-tick graph evaluation, routing by request class, retries, operations (the only implementation of their rules: `createSimulation` checks a scenario's incidents by replaying them through it), incidents (marked `noEffect` when they change nothing), end-to-end metrics (ADR 0004). It never names a component type, which `tests/simulation-genericity.test.ts` enforces |
| `choices/` | User choices as recipes that produce operations: add app server, upgrade database, add index, add cache, add read replica, restart cache, shed browsing, stop shedding, stop retries and skip abandoned requests |

**Inside the UI (ADR 0005):**

| Path | Role |
|---|---|
| `App.tsx`, `App.css`, `Controls.tsx`, `ScenarioPicker.tsx`, `ScenarioIntro.tsx`, `ChoicesPanel.tsx`, `EventLog.tsx`, `ThemeToggle.tsx` | The page, laid out like an observability console. Breakpoints are 48, 64 and 80em. Below 64em one column, with the diagram right below the toolbar; from 80em the choices sit in a sticky right rail. From 64em nothing above the diagram changes height during a run, so it does not move. The comment at the top of `App.css` explains the layout and its sizes; the one in `App.tsx` explains focus, the run summary and the two views |
| `theme.ts` | The colour theme: dark by default, light if the visitor chose it, remembered in `localStorage` (`systemsim-theme`). An inline script in `index.html` sets it before the first paint |
| `stats/` | The live stat tiles: the latest tick's p99, error rate, throughput and monthly cost. Measurements, not scores: a tile warns only against a fixed line, always with text as well as colour |
| `metricsRules.ts` | The one place the UI decides that nothing completed or nothing finished in a tick, shared by the graphs, the run summary and the stat tiles, so they never disagree |
| `tokens.css`, `tokens.ts` | The design tokens. `tokens.ts` holds the dark and the light palette, which the canvas graphs read too. `tokens.test.ts` checks that the two files match, that no other stylesheet uses raw colours and that contrast meets WCAG AA |
| `playback/` | A pure reducer over `handle()` and the `usePlayback` hook: a 333 ms timer, 1× = 3 ticks per second, up to 8×. Choices are queued and apply at the start of the next tick |
| `diagram/` | Layered SVG layout and the architecture diagram: health, load, arrivals, capacity (servers, cores, the share of requests a cache answered and its warmth, load shedding), first attempts plus retries on each edge (`TickMetrics.edges`), and which edges carry reads only |
| `debrief/` | The run summary when a run finishes: a pure summary of the metrics history, the same scenario with no choices played through `handle` and memoised, and a modal dialog that shows both side by side with the choices' notes, without ranking them |
| `assumptions/`, `view.ts` | The assumptions page at `#assumptions` (`content.ts`, checked against ADR 0002 and ADR 0004 by `content.test.ts`). `view.ts` switches views on the URL's hash; the run stays in `App`, so going back keeps it |
| `charts/` | uPlot graphs: latency with the 500 ms target, error rate, throughput including requests waiting to retry, illustrative cost, with incident and choice markers (not for incidents that changed nothing) |

**Extension points.**
- *Component type:* one module, one line in `components/registry.ts`, its tests and later its UI. If it needs more than that, revisit the boundaries.
- *Choice:* one module in `choices/` and its registration.
- *Scenario:* a JSON file in `src/scenarios/` that uses existing components and incidents. It needs no engine change.

**Key documents.**
- `docs/adr/0001`–`0005`: stack and hosting, the flow-based engine, module boundaries, end-to-end latency, UI state and playback (including the debrief and the hash-based assumptions page).
- `docs/design/engine-interfaces.md`: the scenario format, the component contract, operations and the message API, kept in step with the code.
- `docs/design/step-1-engine-tasks.md`: the step 1 task list and the playback assumption (3 ticks per second).
- `docs/design/step-2-ui-tasks.md`: the step 2 task list and its done checks.
- `docs/design/step-3-ui-tasks.md`: the step 3 task list and its done checks.
- `docs/design/step-4-cold-cache-tasks.md`: the step 4 task list, its decisions and done checks.
- `docs/design/step-5-launch-tasks.md`: the step 5 task list, its decisions and done checks, and the manual steps for going live (Pages settings and the DNS record).
- `docs/design/ui-refresh-tasks.md`: the UI refresh (step 5b) task list, its decisions and done checks.
- `docs/design/retry-storm-tasks.md`: the retry storm's task list, its model decisions and done checks.

## Scenarios

Cold cache, Growing pains and Retry storm use an online shop: reads are "Browse products" and writes are "Place order". Ticket release uses a ticket shop ("Browse events", "Buy tickets"). The format supports other apps through the scenario's `app` labels, so the choices' texts name no particular app.

- **Cold cache:** steady high load. The cache fails and exposes an undersized database that is already indexed. Something goes wrong after about 20 seconds of playback. The cache comes back by itself at tick 120, empty. Responses, each with its own cost and side effects: restart the cache (back sooner, but cold, so the database stays overloaded while it warms), shed browsing (the database copes and no order fails, but more requests are turned away in total than doing nothing loses to timeouts, and it stays on until stopped), a read replica (most of the overload goes, but the database stays just above 100% because every order still reaches it), a bigger database (fixes it, costs more), or an app server (does not help).
- **Growing pains:** 1,000 to 20,000 users. The database becomes the bottleneck. Adding app servers does not help; an index, a cache, a read replica or a bigger database each help, with different costs and side effects. A replica only buys time until growth overtakes it.
- **Ticket release:** a sale opens at tick 90 (30 seconds of playback) and 2,000 users become 30,000 for 120 ticks. Both the app servers and the database are too small, so no single choice is enough, and app servers alone only move the limit to the database. Two app servers plus a bigger database get through it if made before the sale; with a cache instead, only if it also has time to warm up. Made 30 ticks into the sale, both lose requests, the cache more. A replica instead leaves the database just above 100%. Shedding browsing from the moment the sale opens keeps every purchase fast and costs no money, but turns away more than doing nothing loses.
- **Retry storm:** steady load at 80% of the database's capacity, 3 retries on `app -> db`, a 1 s database timeout and a database that still does 30% of the work of each request that has timed out (`abandonedWorkShare`; the outcome depends on this illustrative number: at 0.2 there is no lasting storm, at 0.5 shedding can come too late to end it). A backup job halves its speed from tick 60 to 80, and with no choices about 78% of requests keep failing to the end, although the database is healthy again (a metastable failure). Stopping retries, skipping abandoned requests or a bigger database ends it at any time; more app servers never do. Shedding browsing ends it too, for good, but it must last until about the end of the slowdown, and for at least 3 ticks once the storm is running. The storm needs the short timeout: with a long one the queue absorbs the retries (ADR 0002, item 7).

`src/scenarios/scenarios.test.ts` checks each story by comparing outcomes, e.g. that a cache gives fewer errors than an index. `scenarios.calibration.test.ts` records the exact numbers. Updating it is expected when the model is tuned.

## Status and roadmap

Build order:

1. **Engine and tests, no UI:** done. Tasks are in `docs/design/step-1-engine-tasks.md`. Scenario and graph sizes are capped in `src/engine/scenario/limits.ts`, so no input can run the engine out of memory or into a hang.
2. **Diagram and graphs:** done. Tasks are in `docs/design/step-2-ui-tasks.md`.
3. **Growing pains in the UI:** done. Tasks are in `docs/design/step-3-ui-tasks.md`. Scenario intros live in `src/scenarios/index.ts` as UI text, outside the engine's scenario format.
4. **Cold cache in the UI:** done. Tasks are in `docs/design/step-4-cold-cache-tasks.md`. Edges can carry only some request classes, which a read replica needs; the engine's numbers decide the outcomes: the scenario files were not tuned to favour a choice, and the shedding share (6 in 10) is the smallest measured share that keeps the database below 100%.
5. **Design pass and launch:** done. Tasks are in `docs/design/step-5-launch-tasks.md`. Design tokens with a contrast test, Playwright browser tests in CI, the run summary (the visitor's run next to no choices, without ranking), the assumptions page at `#assumptions` (checked against the ADRs), share metadata and a favicon, `npm run screenshots`, the README, and a GitHub Pages deploy workflow.
   - **5b. UI refresh:** done. Tasks are in `docs/design/ui-refresh-tasks.md`.
6. Side-by-side comparison.
7. More scenarios, being built before step 6 (Njål, 2026-12-30):
   - **Ticket release** (sudden spike): done, with no engine change.
   - **Retry storm:** done, with wasted work in the engine. Tasks are in `docs/design/retry-storm-tasks.md`.
   - **Premature microservices:** next. It needs network time between components first, which is zero today.
8. Sandbox: the visitor sets up the system instead of picking a scenario. First version: app presets, users, app servers, cache and database size, with a shareable link, all as a form that builds an ordinary scenario. Later: database types (kinds, not brands, unless the numbers have a source) and deployment (zones, failover, autoscaling, startup delays).

**Done when, for the first version:**
- It runs in a browser from a public link, without login.
- A first-time visitor sees something go wrong within about 60 seconds.
- Every scenario can be completed, and different choices give clearly different outcomes.
- The engine tests cover the behaviours below.
- CI runs on every push.
- The README opens with a description, a visual and the live link, then explains purpose, architecture and trade-offs.
- The simulator links to the source code and Njål's website.
- The page has a title, description and preview image for sharing.
- It is usable on a phone, even if the full experience is designed for desktop.

*Status:* every item is met except the public link, which works once the manual Pages and DNS steps in `docs/design/step-5-launch-tasks.md` ("Going live") are done.

**Engine behaviours the tests cover:**
1. Latency rises non-linearly as utilisation approaches 100%.
2. Backlog grows above capacity and drains below it.
3. Adding app servers does not raise throughput when the database is the bottleneck.
4. A higher cache hit rate lowers database load, and a cache failure sends it back.
5. A cache gives little benefit under a write-heavy load.
6. Retries increase load on a component that is already failing.
7. The same inputs always give the same outputs.

## Known follow-ups

- **Wasted work is partly modelled.** It is off by default and only the database and read replica have it (`abandonedWorkShare`); only the queue's overflow costs work (ADR 0002, item 7). Cold cache, Growing pains and Ticket release leave it off, which is also why load shedding looks worse there than it often is in real outages.
- **Retries have no backoff or budget.** Stopping them altogether is the only choice, although real systems more often limit them.
- **Assumptions page.** Every model simplification lives in ADR 0002's list (and ADR 0004's consequences); the in-app page (`src/ui/assumptions/content.ts`) must have an entry for each, which `content.test.ts` checks.
- **Scaling down.** No choice removes app servers or shrinks the database, so in Ticket release the extra capacity still costs money after the sale.
- **Delayed choices.** Upgrades and other choices take effect instantly. A provisioning delay or failover would be more realistic, and would make upgrading the database less of an instant fix in Cold cache.
- **UI:** a phone-width diagram scrolls sideways inside its panel; a vertical layout would avoid that. Two arcs over the same columns would overlap (no scenario has one yet). The graphs' dash patterns are not rebuilt if the screen's pixel density changes. With a replica, the labels on the edges to the database and the replica sit tightly between the two sloping lines (a halo keeps them readable; `e2e/layout.spec.ts`). Below 64em the toolbar wraps, so the diagram can still move down once when a run finishes and "Finished" and "Show run summary" appear; from 64em it does not (`e2e/layout.spec.ts`). The layout's range media queries (`48em <= width < 80em`) need Safari 16.4 or later; older browsers ignore every one of them and show the one-column layout at all widths. Between 48 and 80em the tagline is drawn below the scenario picker, out of source order (CSS grid areas); it is plain text, so the focus order is unaffected. From 80em the tagline disappears when the picker leaves it too little room (from about five scenarios at 1280 px).
- **Floating-point residues.** The engine can report values such as 1e-16 where the answer is exactly zero. The UI handles them: the run summary and the graphs count rates below `NEGLIGIBLE_RPS` (`src/ui/format.ts`) as 0, and the graphs' y scales have a minimum top (`MIN_SCALE_TOP` in `charts/MetricsCharts.tsx`), so a residue sits on the zero line. Snapping them to 0 in the engine would be cleaner.
- **Revived load is trusted.** `step` re-checks a revived state's graph and ids but not its load pattern or traffic multiplier, so a hand-edited state can still overflow the offered rate. The scenario schema caps both at load.
- **Removing a node** with a backlog drops those queued requests from the conservation sum. This is documented and pinned by a test.

## Workflow

- Work on a branch, open a pull request to `main`, and let CI pass before merging.
- Every change passes `npm run typecheck`, `npm run lint` and `npm test`.
- Update the matching ADR or `docs/design/engine-interfaces.md` in the same change when behaviour or interfaces change.
- Update this file in the same change when structure, status, decisions or follow-ups change. Move roadmap items to done as each build step finishes.
