# Build step 1: engine and tests, no UI

Each task can be tested on its own. Every task must end with `npm run typecheck`, `npm run lint` and `npm test` passing. The numbers in brackets refer to the engine behaviours listed in CLAUDE.md ("Status and roadmap").

| # | Task | Acceptance criteria |
|---|---|---|
| 1 | **Scaffold.** Vite + React + strict TypeScript, Vitest, ESLint, `src/{engine,scenarios,ui}`, a separate engine tsconfig without the DOM lib, and scripts for typecheck, lint and test. | All three scripts pass. A test fixture proves that importing `ui` from `engine` fails lint, and that using `document` in `engine` fails typecheck. Using `Math.random` or `Date` in `engine` fails lint. |
| 2 | **CI.** A GitHub Actions workflow that runs typecheck, lint and test on every push and pull request. | The workflow uses the same npm scripts. It goes green on the first push. |
| 3 | **Queueing math** (`engine/queueing.ts`): Erlang C, wait percentiles, timeout fraction, the backlog step, and joining the two models at ρmax. | Results match published M/M/c values within 1%. [1]: latency at ρ = 0.5, 0.8, 0.9 and 0.95 rises faster than linearly. Continuity: latency changes by less than 5% across ρmax. [2]: the backlog grows above capacity and drains below it. |
| 4 | **Scenario schema v1** with validation and the migration table. | A valid example passes. Invalid input fails with a readable path. An unknown version is rejected. Migration is a no-op for version 1. |
| 5 | **Component contract, registry and four components:** LB, app server, cache, database. | Each component has its own unit tests. The core loop never refers to a specific component type (checked in review). [5]: with a 50/50 read/write mix, the cache reduces database load much less than with 95/5. |
| 6 | **Simulation core:** graph building, topological step, retries with a one-tick delay, and metrics per node. | [3]: when the database is saturated, adding app servers does not raise throughput. [6]: retries raise arrivals at a component that is already failing. [7]: the same scenario and actions give deep-equal metrics over 1,000 ticks. |
| 7 | **Operations, incidents and choices registry.** | Incidents fire on their tick. Choices produce operations and notes. [4]: a higher hit rate lowers database arrivals, and a cache going down sends them back. Operations survive a JSON round trip. |
| 8 | **End-to-end metrics:** path percentiles combined into a mix, throughput, error rate, cost. Write ADR 0004 on the percentile approximation. | Tests on known mixes, such as a 100% single path matching the sum of its components. Cost adds up across nodes. |
| 9 | **Message API and serialisable state.** | `handle` covers load, step and reset. Stringifying and parsing the state mid-run, then carrying on, gives the same results as an uninterrupted run. Invalid scenarios come back as `error` events, not exceptions. |
| 10 | **Headless scenario check:** draft Growing pains and Cold cache as data and run them in tests. | In Growing pains, doing nothing, adding an index, adding a cache, and upgrading the database give clearly different p99 and error rate. In Cold cache, the cache failure makes database utilisation go above 100%. |

**Playback assumption:** the UI plays scenarios at an assumed default of 3 ticks per second (`ASSUMED_TICKS_PER_SECOND` in `src/scenarios/index.ts`, shared by the UI and the scenario tests). The "a first-time visitor sees something go wrong within about 60 seconds" check is measured against that: 60 s ≈ 180 ticks. "Goes wrong" means what the visitor sees: the end-to-end p99 is above the 500 ms latency target (`LATENCY_TARGET_MS`), or more than 1% of requests fail.

**Dependencies between tasks:** 1 → (2, 3, 4) → 5 → 6 → (7, 8) → 9 → 10. Tasks 2, 3 and 4 touch different files and can run in parallel.

**Dependencies to install in task 1:** react, react-dom, zod, vite, typescript, vitest, eslint, typescript-eslint, @vitejs/plugin-react.
