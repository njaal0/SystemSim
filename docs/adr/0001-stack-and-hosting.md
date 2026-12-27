# ADR 0001: Stack and hosting

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

SystemSim is a portfolio project that runs in the browser. Reviewers will judge the code and the product, and Njål has to be able to explain both. It needs no backend (see CLAUDE.md, "Working principles": wait until there is a real need). The link will be printed on a CV, so it must not change when the hosting does.

## Decision

- **Language:** TypeScript in `strict` mode everywhere, plus `noUncheckedIndexedAccess`.
- **UI:** React with Vite.
- **Architecture diagram:** SVG rendered by React.
- **Graphs:** uPlot (canvas). It is small and fast enough to redraw many series each tick.
- **Tests:** Vitest, which shares Vite's config and TypeScript handling.
- **Scenario validation:** zod. A schema gives runtime validation and the static type from one definition.
- **Lint:** ESLint with typescript-eslint and a module-boundary rule (see ADR 0003).
- **Deployment:** a static build on a free static host (GitHub Pages, Netlify or Cloudflare Pages), served from a subdomain of Njål's website, planned as `systemsim.njaalnordal.no`. The CV link points at the subdomain, so the host can change without the link changing.
- **CI:** GitHub Actions runs typecheck, lint and tests on every push.
- **UI language:** English.

## Consequences

- One language for engine and UI keeps the project easy to explain. If the engine ever needs to move to WebAssembly, the message-style API (ADR 0003) is what keeps the UI from changing.
- zod adds a runtime dependency to the engine. We accept it because hand-written validation would be longer and easier to get wrong.
- Not considered for now: server rendering, a state-management library, a component library. Add them only when there is a real need.
