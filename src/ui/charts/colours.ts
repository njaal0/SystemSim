// Chart colours from the Okabe–Ito palette, which stays distinguishable with
// the common forms of colour blindness. The light members (yellow, sky blue,
// orange) are left out, and reddish purple is darkened from #CC79A7 (3.1:1 on
// white) to #a0457a (5.8:1), so the incident markers stay readable. Lines that
// share a chart also differ in dash pattern, so colour is never the only cue.
//
// Constants rather than CSS variables, because uPlot draws on a canvas and
// takes colours as strings.

export const chartColours = {
  blue: "#0072B2",
  vermillion: "#D55E00",
  green: "#009E73",
  purple: "#a0457a",
  grey: "#555555",
  /** Okabe–Ito black, for a fourth line on one chart. */
  black: "#000000",
  /** Axis text and grid lines. */
  axis: "#333333",
  grid: "#e5e5e5",
} as const;
