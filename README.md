# SystemSim

*See how software systems behave under load, failure and growth.*

**Live:** [systemsim.njaalnordal.no](https://systemsim.njaalnordal.no)

![SystemSim in the Cold cache scenario at tick 75, in the dark theme. The architecture diagram shows the cache down and the database at 231% load with 567 retries a second on top of the normal traffic, with the choices in a column beside it. Below are stat tiles reading p99 latency 3,007 ms, over the 500 ms target, and a 32% error rate, then the event log and the latency, error rate, throughput and cost graphs.](docs/screenshots/cold-cache-desktop.png)

*Cold cache, tick 75: the cache is down and the database is overloaded.*

## What it is and why

SystemSim is a browser-based simulator of a small web system: a load balancer, app servers, a cache and a database. You pick a scenario, watch the system under load, change the architecture and see what happens to latency, errors, throughput and cost.

It is a pure simulator, not a game: there are no scores, no winning and no random events for drama. It is meant to teach. Every choice has consequences that could happen in a real system, and most have a cost or a side effect as well as a benefit.

Three scenarios use an online shop, where reads are "Browse products" and writes are "Place order". Ticket release is a ticket shop, with "Browse events" and "Buy tickets":

- **Cold cache.** Steady high load. After about 20 seconds of playback the cache fails and exposes a database that is too small to serve the shop on its own. Restarting the cache, turning away some browsing, adding a read replica and upgrading the database each help in a different way. Adding app servers does not help.
- **Growing pains.** The shop grows from 1,000 to 20,000 users over about six months. The database becomes the bottleneck. More app servers do not help; an index, a cache, a read replica or a bigger database each do, with different costs and side effects.
- **Ticket release.** Tickets for a big concert go on sale, and 2,000 users become 30,000 at once. Both the app servers and the database are too small, so fixing one leaves the other as the limit. More app servers with a bigger database get through the sale if they are in place before it opens. With a cache instead, they do too, but the cache also needs time to warm up first.
- **Retry storm.** A backup job slows the shop's database down for 20 seconds. The app servers retry every request that times out, and the database spends time on requests nobody is waiting for any more, so the outage goes on after the database is back at full speed. Stopping the retries, skipping abandoned requests or a bigger database ends it. So does turning away browsing for at least a few seconds once the slowdown is over. Adding app servers does not help.

A visit takes a few minutes. Pick a scenario and press play, and watch the diagram and graphs. Make a choice when something goes wrong; it applies on the next tick and shows up in the diagram and as a marker on the graphs. When the run ends, a run summary puts your run next to the same scenario played with no choices.

The page is laid out like a monitoring console: the diagram comes first, with the choices beside it on a wide screen, and four tiles show the latest tick's p99 latency, error rate, throughput and monthly cost above the graphs. The tiles are measurements, not scores; only p99 latency and the error rate are ever marked, against the 500 ms target and zero. It opens in a dark theme, and a switch in the top bar changes it to a light one, which the browser remembers.

![Growing pains at tick 300, after a cache was added at tick 150. The diagram shows the database back to 62% busy, the stat tiles a p99 latency of 46 ms against the 500 ms target and a 0% error rate, and the latency and error graphs the spike before the choice and the recovery after it.](docs/screenshots/growing-pains-desktop.png)

*Growing pains, tick 300: a cache added at tick 150 took the database out of overload.*

![The run summary after a Cold cache run where the cache was restarted at tick 75. It lists failed requests, ticks over the 500 ms target, the highest p99 latency and the final monthly cost for the run and for no choices, with the choice's note below.](docs/screenshots/debrief.png)

*The run summary compares the two runs side by side and does not rank them. Below the table are the choices made and their side effects.*

![SystemSim in the light theme at 1024 pixels wide: the top bar with the scenario switch and the theme switch, the Cold cache intro, the playback toolbar at tick 75, and the diagram with the cache down and the database overloaded.](docs/screenshots/cold-cache-light.png)

*The light theme, chosen with the switch at the top right.*

<img src="docs/screenshots/phone.png" width="300" alt="SystemSim on a phone: the top bar, the short Cold cache intro and the playback controls, then the diagram showing the crashed cache with 1,000 requests a second and 567 retries heading on to the database, then the start of the choices.">

*On a phone, the panels stack into one column, and the diagram is on the first screen, right below the controls.*

## How it works

### The engine

The engine (`src/engine`) is plain TypeScript with no DOM and no React. It is a **flow model**, not a per-request simulation ([ADR 0002](docs/adr/0002-flow-based-engine.md)):

- **Rates per tick.** Time moves in ticks of one simulated second. Each component receives an arrival rate per request class (reads and writes), serves what its capacity allows, and passes the rest of the flow on along the graph.
- **Queueing.** Below capacity, latency comes from the M/M/c queueing model (Erlang C), which gives the sharp rise in latency as utilisation nears 100%. Above capacity, a backlog builds up, then drains when load falls. Requests that would wait past a component's timeout fail.
- **Retries.** An edge can retry failed requests. A retry is sent in the next tick and goes back to the failing component, which adds load to something that is already struggling.
- **End-to-end latency.** Percentiles do not add up, so the end-to-end p50 and p99 are built from the paths requests take (for example a cache hit against a cache miss that goes on to the database), weighted by the traffic on each path ([ADR 0004](docs/adr/0004-end-to-end-latency.md)).
- **Deterministic.** Lint rules ban `Math.random`, `Date` and other sources of hidden state inside the engine. The same scenario and the same choices always give the same numbers, which keeps the tests exact.

One tick costs about the same for a thousand users as for a million, because the engine works with rates, not requests.

### Module boundaries

```
ui  ──▶  engine   (only through src/engine/index.ts)
ui  ──▶  scenarios
scenarios  ──▶  engine
```

The UI and the scenarios import the engine only through its one public entry point. ESLint enforces the allowed directions, the engine has its own `tsconfig` with no DOM library, and a test proves the rules catch a violation ([ADR 0003](docs/adr/0003-module-boundaries.md)). Scenarios are JSON data validated by a zod schema, so a new scenario that uses existing components needs no engine change. Component types and choices each plug in through a single registry.

### The message API

The UI talks to the engine through one pure function, `handle(engine, command) → { engine, events }`. The commands are `load`, `step` and `reset`; the events are `loaded`, `ticked`, `finished` and `error`. It never throws and its state is plain JSON, so it could move into a Web Worker, or be rewritten in another language, without changing the UI. In the UI, a plain reducer holds the engine state and the metrics history, and a timer runs three ticks a second at 1× ([ADR 0005](docs/adr/0005-ui-state-and-playback.md)).

The exact types, the scenario format and the component contract are in [docs/design/engine-interfaces.md](docs/design/engine-interfaces.md). [ADR 0001](docs/adr/0001-stack-and-hosting.md) covers the stack and hosting.

## Trade-offs and honesty

- **A flow model, not per-request simulation.** It is fast, smooth and deterministic, and cause and effect are easy to see. The cost: results are averages, and tail latency is put together from formulas rather than measured from individual requests.
- **No backend.** Everything runs in the browser and the site is static, so there is nothing to operate or pay for. Nothing is saved between visits.
- **The engine runs on the main thread.** A tick takes well under a millisecond for these scenarios, so a Web Worker would add complexity for no visible gain. The message API keeps that move cheap if it is ever needed.
- **Illustrative numbers.** Capacities and prices show trade-offs; they are not benchmarks or cloud quotes. Effects the engine cannot measure honestly, such as stale data from a replica, are shown as written notes, not invented scores.
- **The assumptions page.** Every known simplification is listed in plain English in the app at [/#assumptions](https://systemsim.njaalnordal.no/#assumptions). A test checks that page against the ADRs: each simplification in ADR 0002's list needs exactly one entry on the page, and each named consequence in ADR 0004 must be marked as covered or not relevant to visitors. So a simplification added to ADR 0002 fails the tests until it reaches the page.
- **Known gaps.** Timed-out work costs a server nothing unless a scenario says so for its database, as Retry storm does. Choices also take effect at once, with no provisioning delay or failover. The full list of follow-ups is in [CLAUDE.md](CLAUDE.md#known-follow-ups).

## Running it

Prerequisites: Node.js 24 or later.

```sh
npm ci
npm run dev          # Vite dev server; open the printed URL
npm test             # unit and UI tests (Vitest, jsdom for the UI)
npm run e2e          # browser tests (Playwright, Chromium) against the production build
npm run screenshots  # makes the README screenshots and the share image again
npm run typecheck    # tsc -b over every project
npm run lint         # ESLint, including the module-boundary rules
npm run build        # production build in dist/
```

The first time, install the browser for `npm run e2e` and `npm run screenshots` with `npx playwright install chromium`.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs typecheck, lint, the unit tests, the browser tests and the build on every push and pull request. Every push to `main` deploys the site to GitHub Pages ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)).

## Project structure

```
src/
  engine/      the simulation: pure TypeScript, deterministic, no DOM
  scenarios/   scenario data (JSON), their intros and their story tests
  ui/          React app: playback, diagram, graphs, run summary, assumptions page
e2e/           Playwright browser tests: smoke, layout and theme checks
scripts/       screenshots.ts, which makes the README images and the share image
tests/         cross-module checks: module boundaries, engine genericity, share metadata
docs/
  adr/         architecture decision records 0001–0005
  design/      engine interfaces and the task list for each build step
  screenshots/ the images in this README
public/        favicon, share image and CNAME, copied into the build
```

[CLAUDE.md](CLAUDE.md) is the project's working notes: requirements, architecture, status and known follow-ups.

## Author

Built by Njål Nordal: [njaalnordal.no](https://njaalnordal.no).
