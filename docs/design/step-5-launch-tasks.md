# Build step 5: design pass and launch

Goal: SystemSim looks finished, explains its own limits, sums up each run, and is live at `systemsim.njaalnordal.no` with a README and share preview that show the finished look.

It stays a simulator, not a game: the debrief compares consequences, never scores them.

Every task ends with `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` passing (and `npm run e2e` once it exists).

## Decisions (agreed with Njål)

- **Look:** clean, light and technical, like good developer docs: a very light background, one accent colour, clear type. Status colours are kept for health, always with text as well.
- **Hosting:** GitHub Pages, deployed by GitHub Actions from `main`, at `systemsim.njaalnordal.no` (one CNAME record at the DNS provider, which Njål adds).
- **Browser tests and images:** Playwright (a dev dependency). A browser test checks what jsdom cannot (layout, overlap, no sideways scroll), and a script makes the README screenshots and the share image, so they can be made again when the look changes.
- **Debrief:** at the end of a run, the visitor's run next to the same scenario with no choices, plus the written trade-offs of each choice made.

## Done when

- The page uses one set of design tokens (colours, spacing, type) in CSS custom properties. Text and status colours meet WCAG AA contrast (a test checks the token pairs). A reads-only edge no longer uses the dashed style that means trouble elsewhere.
- When a run finishes, a debrief shows: the choices made, with their ticks and notes; and for the visitor's run and for no choices: failed requests, the share of ticks over the 500 ms target, the highest p99, and the final monthly cost. Neutral wording, no verdicts or colours that rank the runs. It can be reopened until the run is reset.
- An assumptions page, linked from the header and the intros, lists in plain English every known simplification (ADR 0002, ADR 0004 and the assumptions notes in CLAUDE.md), and says what the numbers are and are not.
- `npm run e2e` (Playwright, Chromium) runs in CI and checks: the page loads; a scenario plays; a choice applies and shows in the diagram; the debrief appears at the end; the assumptions page opens; at 375 px the page does not scroll sideways; diagram labels do not overlap other boxes in either scenario, with or without a replica.
- `npm run screenshots` makes the README screenshots and a 1200 × 630 share image.
- `index.html` has a title, description, canonical URL, Open Graph and Twitter card tags pointing at the share image, and a favicon.
- A GitHub Pages workflow deploys `main`; the build has a `CNAME` for `systemsim.njaalnordal.no`. Once the DNS record exists, the site loads there over HTTPS without login.
- The README opens with a one-line description, a screenshot and the live link, then explains the purpose, the architecture and the trade-offs, and how to run and test it.
- CLAUDE.md, ADR 0001 and ADR 0005 match the code.

## Tasks

| # | Task | Acceptance criteria |
|---|---|---|
| 1 | **Design pass.** Design tokens; header, panels, buttons, choices, event log, intro; diagram and chart colours from the tokens; the reads-only edge style. | Contrast test for token pairs; existing tests pass; looks checked in task 2's screenshots. |
| 2 | **Playwright.** `@playwright/test`, config, `npm run e2e` with the smoke and layout checks above, a CI job. | Tests pass locally and in CI. |
| 3 | **Debrief.** A pure summary function over a run's history (unit tests), the no-choice run computed through the engine, a debrief panel. | Unit and App tests, including no ranking words. |
| 4 | **Assumptions page.** Content in one module, reachable from the header and intros, back to the simulator without losing the run. | App tests; every simplification in the ADR lists appears (test). |
| 5 | **Share metadata and screenshots.** `index.html` tags, favicon, `npm run screenshots`, the images committed. | Tags present (test); images made by the script. |
| 6 | **Deployment.** Pages workflow, `CNAME`, ADR 0001. | Workflow runs on `main`; the step for the DNS record written down for Njål. |
| 7 | **README and docs.** README, CLAUDE.md (status, structure, follow-ups), ADR 0005. | CLAUDE.md matches the code. |

**Order:** 1 and 2 in parallel (different files), then 3, then 4, then 5, 6 and 7.

**Not in step 5:** side-by-side comparison of two runs while playing (step 6), new scenarios (step 7), a dark theme.
