// Graph colours, by role, from the design tokens (../tokens.ts), so the
// graphs share the page's palette in either theme. The lines use the
// Okabe–Ito palette (lightened for the dark theme), which stays
// distinguishable with the common forms of colour blindness: its blue is the
// page's accent, and its light members (yellow, sky blue, orange) are left
// out, as is its bluish green, which is too close to the choice markers.
// Lines that share a chart also differ in dash pattern, so colour is never
// the only cue.
//
// Strings rather than CSS variables, because uPlot draws on a canvas and
// takes colours as strings. So a theme change has to rebuild the charts.

import { themes, type Theme } from "../tokens.ts";

export interface ChartColours {
  readonly blue: string;
  readonly vermillion: string;
  readonly grey: string;
  /** In place of Okabe–Ito black, for a fourth line on one chart: the text colour, so light on dark. */
  readonly black: string;
  /** Incident and choice markers, as in the event log. */
  readonly incident: string;
  readonly choice: string;
  /** Axis text and grid lines. */
  readonly axis: string;
  readonly grid: string;
}

export function chartColours(theme: Theme): ChartColours {
  const palette = themes[theme];
  return {
    blue: palette.accent,
    vermillion: palette.chartVermillion,
    grey: palette.textMuted,
    black: palette.text,
    incident: palette.incident,
    choice: palette.choice,
    axis: palette.textMuted,
    grid: palette.border,
  };
}
