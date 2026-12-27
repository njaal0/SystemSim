// Graph colours, by role, from the design tokens (../tokens.ts), so the
// graphs share the page's palette. The lines use the Okabe–Ito palette,
// which stays distinguishable with the common forms of colour blindness:
// its blue is the page's accent, and its light members (yellow, sky blue,
// orange) are left out. Lines that share a chart also differ in dash pattern,
// so colour is never the only cue.
//
// Constants rather than CSS variables, because uPlot draws on a canvas and
// takes colours as strings.

import { colours } from "../tokens.ts";

export const chartColours = {
  blue: colours.accent,
  vermillion: colours.chartVermillion,
  green: colours.chartGreen,
  grey: colours.textMuted,
  /** In place of Okabe–Ito black, for a fourth line on one chart. */
  black: colours.text,
  /** Incident and choice markers, as in the event log. */
  incident: colours.incident,
  choice: colours.choice,
  /** Axis text and grid lines. */
  axis: colours.textMuted,
  grid: colours.border,
} as const;
