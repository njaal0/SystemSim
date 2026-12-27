// The colour palette: the one source of truth for every colour in the UI.
//
// CSS reads these as custom properties from tokens.css (`text` becomes
// `--colour-text`, `textMuted` becomes `--colour-text-muted`). The graphs
// read them from here, because uPlot draws on a canvas and takes colours as
// strings. tokens.test.ts checks that tokens.css matches this module and
// that the important pairs meet WCAG AA contrast.
//
// Look: clean and light, like developer documentation. One accent colour,
// Okabe–Ito blue, which is also the graphs' main line colour and stays
// distinguishable with the common forms of colour blindness. Status colours
// are always paired with text, never the only signal.

export const colours = {
  /** The page behind the panels. */
  background: "#f6f8fa",
  /** Panels, diagram boxes, buttons. */
  surface: "#ffffff",
  /** Hovered and soft-disabled buttons, choice cards. */
  surfaceSubtle: "#eef2f6",
  /** Panel and divider borders: decorative, not a contrast pair. */
  border: "#d0d7de",
  /** Borders that carry meaning: diagram boxes, edges, button hover. */
  borderStrong: "#6e7781",
  text: "#1f2328",
  textMuted: "#59636e",
  accent: "#0072b2",
  accentHover: "#005a8c",
  /** Text on an accent background. */
  accentText: "#ffffff",

  // Status, always shown with text as well.
  healthy: "#1a7f37",
  degraded: "#9a6700",
  down: "#424a53",
  downSurface: "#e6eaef",
  /** Overloaded nodes, retries and the error alert. */
  overloaded: "#cf222e",
  overloadedSurface: "#ffebe9",

  // Event kinds, shared by the event log and the graphs' markers.
  incident: "#a0457a",
  choice: "#007a5a",

  // Graph lines from the Okabe–Ito palette, besides the accent blue. Lines
  // that share a graph also differ in dash pattern.
  chartVermillion: "#d55e00",
  chartGreen: "#009e73",
} as const;

export type ColourToken = keyof typeof colours;

/** `textMuted` → `--colour-text-muted`, the custom property tokens.css defines. */
export function cssVariableName(token: ColourToken): string {
  return `--colour-${token.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}
