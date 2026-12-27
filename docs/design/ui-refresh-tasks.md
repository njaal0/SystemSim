# UI refresh: dark console look

**Status:** done (step 5b in CLAUDE.md's roadmap).

The step 5 design pass gave the page one set of tokens and a clean light look, but it still reads like a settings form: long text in identical white cards, with the diagram below the fold. This step makes it look and work like a modern observability console, dark by default.

## Decisions (Njål, 2026-12-27)

- **Direction: observability console.** Dark and dense, in the style of Grafana, Datadog or Vercel: deep slate background, subtle borders, bright status colours, tabular monospace numbers. It suits a tool about latency and load.
- **Layout: diagram first.** A compact top bar holds the brand, the scenario switch, the links and the theme toggle. A playback toolbar comes next, then the diagram as the hero with the choices in a side rail. The long intro shrinks to a short summary with "Read more".
- **Live stat tiles.** Current p99 latency (against the 500 ms target), error rate, throughput and monthly cost, from the latest tick. They are measurements, not scores, so they fit the "pure simulator" rule: no grades and no verdicts.
- **Theme: dark first, toggle, remembered.** A first visit always opens dark. A toggle in the top bar switches to light, and the browser remembers the choice (`localStorage`). A small inline script in `index.html` sets the theme before the first paint, so a light-mode visitor never sees a dark flash, or the reverse.
- **No new dependencies, no web font.** System fonts stay; monospace with tabular figures for numbers.

## Decisions made along the way

- **The rail from 80em, not 64em.** With four columns of nodes the diagram is drawn at no less than 925 px (`MIN_SCALE` in `ArchitectureDiagram.tsx`). Between 64em and 80em a rail beside it would leave less than that, and the diagram would scroll sideways inside its panel. So from 64em the diagram runs the full width with the choices beside the event log below it, and the sticky rail starts at 80em, where the left column keeps at least 60rem (960 px at 16 px; 942 px inside the diagram panel's borders and padding, room for the 925 px diagram). The rail takes the rest after the 0.75rem column gap, between 17rem and 22.5rem: 276 px at 1280 px, 360 px from a 1364 px window. From 80em the event log has a fixed height of whole rows, its heading and four entries (10.75rem, measured in the browser), so a new event never moves anything and no entry is cut in half.
- **Breakpoints in em** (48, 64 and 80em), so a larger default font steps the layout down a width sooner instead of squeezing the diagram. The range syntax (`48em <= width < 80em`) needs Safari 16.4 or later; older browsers show the one-column layout.
- **The cost line in accent blue.** It was green, which in the dark palette sits close to the teal choice markers. The cost graph has only one line, so blue cannot be confused with another line on it.
- **The intro split into `watch`, `watchMore` and `timeScale`.** `watch` (one sentence) and `accuracy` (one sentence) are always shown with the summary, so even a phone's first screen says what happens and where to look. The rest of what to watch and what a tick stands for are under "Read more".
- **"Finished", one word.** The finished message was "Finished — reset to run again". One word keeps the toolbar on one row from 64em with "Show run summary" beside it, so the end of a run does not move the diagram. Reset is right there in the toolbar.
- **The tagline out of source order between 48 and 80em.** It sits on a row below the header's controls there (CSS `order`). It is plain text, so the focus order is unaffected.
- **The README images are dark**, the default, with one light-theme shot (`cold-cache-light.png`) to show the switch. The share image is a dark composition of the real diagram and the stat tiles.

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

1. **Themes** (done). Two palettes in `tokens.ts` (dark default), both in `tokens.css` (`:root` / `[data-theme]`), `color-scheme` per theme, the contrast pairs checked per theme. `theme.ts`: reading, storing and applying the theme. The pre-paint script in `index.html`, `theme-color`. The graphs take their colours from the active theme and rebuild on a change. The toggle in the header. The current layout restyled just enough that every part (panels, buttons, diagram, dialog, assumptions page) works in both themes.
2. **Stat tiles** (done). A pure function from the latest `TickMetrics` to four tile values, and a `StatTiles` component with its own CSS, both tested. Not yet placed on the page (task 3 does that). Can run in parallel with task 1: different files.
3. **Layout and console styling** (done). `App.tsx`, `App.css`, `ScenarioIntro`, `ScenarioPicker`, `Controls` and the diagram and chart CSS: the top bar, the playback toolbar, the diagram hero with the choices rail, the collapsed intro, the stat tiles above the graphs, the console look (panels, buttons, status glow, mono numbers). Below 1024 px, one column in a sensible phone order.
4. **Browser tests, screenshots and docs** (done). e2e for the theme (default, toggle, reload, no flash) and the diagram in the first screen; the existing specs updated for the new layout. `npm run screenshots` re-run (dark). README, CLAUDE.md (UI table, layout, roadmap) and ADR 0005 (a decision for the theme and the layout).

Order: 1 and 2 in parallel, then 3, then 4.

All four are done: themes (e2b45e7), stat tiles (e1fe703), layout (fc2da44), and the browser tests, screenshots and docs (task 4: `e2e/theme.spec.ts`, `scripts/screenshots.ts`, README, CLAUDE.md, ADR 0001 and ADR 0005 decisions 10 to 12).
