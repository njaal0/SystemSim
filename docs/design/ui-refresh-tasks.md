# UI refresh: dark console look

The step 5 design pass gave the page one set of tokens and a clean light look, but it still reads like a settings form: long text in identical white cards, with the diagram below the fold. This step makes it look and work like a modern observability console, dark by default.

## Decisions (Njål, 2026-12-27)

- **Direction: observability console.** Dark and dense, in the style of Grafana, Datadog or Vercel: deep slate background, subtle borders, bright status colours, tabular monospace numbers. It suits a tool about latency and load.
- **Layout: diagram first.** A compact top bar holds the brand, the scenario switch, the links and the theme toggle. A playback toolbar comes next, then the diagram as the hero with the choices in a side rail. The long intro shrinks to a short summary with "Read more".
- **Live stat tiles.** Current p99 latency (against the 500 ms target), error rate, throughput and monthly cost, from the latest tick. They are measurements, not scores, so they fit the "pure simulator" rule: no grades and no verdicts.
- **Theme: dark first, toggle, remembered.** A first visit always opens dark. A toggle in the top bar switches to light, and the browser remembers the choice (`localStorage`). A small inline script in `index.html` sets the theme before the first paint, so a light-mode visitor never sees a dark flash, or the reverse.
- **No new dependencies, no web font.** System fonts stay; monospace with tabular figures for numbers.

## Done when

- A first visit opens dark. The toggle switches to light, the choice survives a reload, and the page never paints in the wrong theme first (e2e).
- `tokens.ts` holds a dark and a light palette with the same keys. `tokens.css` matches both, and every contrast pair passes WCAG AA in both themes (`tokens.test.ts`).
- The graphs redraw in the active theme's colours when the theme changes (unit test).
- At 1280×800 and 1440×900 the diagram's top is in the first screen, without scrolling (e2e).
- The stat tiles show the latest tick's p99, error rate, throughput and monthly cost; "–" before the first tick and when nothing completed; p99 over the target is marked with text as well as colour (unit tests).
- The intro is collapsed to a short summary by default and expands with "Read more"; the assumptions link stays reachable (unit test).
- The existing layout checks still pass: no sideways scroll at 375, 800 and 1024 px, no overlapping diagram text, the diagram does not move while playing, focus handling for the run summary and the assumptions page.
- `npm run typecheck`, `lint`, `test`, `build` and `e2e` pass. `npm run screenshots` is re-run, so the README images and the share image show the new look.
- README, CLAUDE.md and ADR 0005 match the code.

## Tasks

1. **Themes.** Two palettes in `tokens.ts` (dark default), both in `tokens.css` (`:root` / `[data-theme]`), `color-scheme` per theme, the contrast pairs checked per theme. `theme.ts`: reading, storing and applying the theme. The pre-paint script in `index.html`, `theme-color`. The graphs take their colours from the active theme and rebuild on a change. The toggle in the header. The current layout restyled just enough that every part (panels, buttons, diagram, dialog, assumptions page) works in both themes.
2. **Stat tiles.** A pure function from the latest `TickMetrics` to four tile values, and a `StatTiles` component with its own CSS, both tested. Not yet placed on the page (task 3 does that). Can run in parallel with task 1: different files.
3. **Layout and console styling.** `App.tsx`, `App.css`, `ScenarioIntro`, `ScenarioPicker`, `Controls` and the diagram and chart CSS: the top bar, the playback toolbar, the diagram hero with the choices rail, the collapsed intro, the stat tiles above the graphs, the console look (panels, buttons, status glow, mono numbers). Below 1024 px, one column in a sensible phone order.
4. **Browser tests, screenshots and docs.** e2e for the theme (default, toggle, reload, no flash) and the diagram in the first screen; the existing specs updated for the new layout. `npm run screenshots` re-run (dark). README, CLAUDE.md (UI table, layout, roadmap) and ADR 0005 (a decision for the theme and the layout).

Order: 1 and 2 in parallel, then 3, then 4.
