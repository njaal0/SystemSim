# ADR 0001: Stack and hosting

- **Status:** Accepted
- **Date:** 2026-12-26 (deployment, browser tests and design tokens updated 2026-12-27, step 5; dark and light palettes, UI refresh)

## Context

SystemSim is a portfolio project that runs in the browser. Reviewers will judge the code and the product, and Njål has to be able to explain both. It needs no backend (see CLAUDE.md, "Working principles": wait until there is a real need). The link will be printed on a CV, so it must not change when the hosting does.

## Decision

- **Language:** TypeScript in `strict` mode everywhere, plus `noUncheckedIndexedAccess`.
- **UI:** React with Vite.
- **Architecture diagram:** SVG rendered by React.
- **Graphs:** uPlot (canvas). It is small and fast enough to redraw many series each tick.
- **Tests:** Vitest, which shares Vite's config and TypeScript handling. Playwright (Chromium) runs the browser tests that jsdom cannot (layout, overlap, no sideways scroll) and the script that makes the README screenshots and the share image (step 5).
- **Styling:** plain CSS with one set of design tokens as CSS custom properties (`src/ui/tokens.css`). The colours come from `src/ui/tokens.ts`, which the canvas graphs also read, so page, diagram and graphs share one palette per theme: a dark one (the default) and a light one with the same keys (ADR 0005).
- **Scenario validation:** zod. A schema gives runtime validation and the static type from one definition.
- **Lint:** ESLint with typescript-eslint and a module-boundary rule (see ADR 0003).
- **Deployment:** GitHub Pages, deployed by a GitHub Actions workflow (`.github/workflows/deploy.yml`) on every push to `main`, to be served at `systemsim.njaalnordal.no`. The intended setup: the custom domain and Enforce HTTPS are set in the repository's Pages settings, with a DNS CNAME record pointing at `njaal0.github.io` (see "Going live" in `docs/design/step-5-launch-tasks.md`). `public/CNAME` names the same domain in the build (GitHub ignores it for Actions deploys, so it only records the domain next to the code). The CV link points at the subdomain, so the host can change without the link changing.
- **CI:** GitHub Actions runs typecheck, lint, unit tests, browser tests and the build on every push and pull request.
- **UI language:** English.

## Consequences

- One language for engine and UI keeps the project easy to explain. If the engine ever needs to move to WebAssembly, the message-style API (ADR 0003) is what keeps the UI from changing.
- zod adds a runtime dependency to the engine. We accept it because hand-written validation would be longer and easier to get wrong.
- Not considered for now: server rendering, a state-management library, a component library. Add them only when there is a real need.
