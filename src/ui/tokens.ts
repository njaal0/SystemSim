// The colour palettes: the one source of truth for every colour in the UI.
//
// CSS reads these as custom properties from tokens.css (`text` becomes
// `--colour-text`, `textMuted` becomes `--colour-text-muted`), one block per
// theme. The graphs read them from here, because uPlot draws on a canvas and
// takes colours as strings. tokens.test.ts checks that tokens.css matches
// both palettes and that the important pairs meet WCAG AA contrast in each.
//
// Two themes with the same keys, so every rule in the stylesheets works in
// both: dark, the default, and light, for visitors who prefer it.
// - Dark looks like an observability console (Grafana, Datadog, Vercel):
//   deep slate page, slightly lighter panels, subtle borders and bright
//   status colours, which suits a tool about latency and load. On a dark
//   page the accent is bright, so text on it is dark.
// - Light is clean, like developer documentation, with Okabe–Ito blue as
//   the accent.
// In both, the graph lines come from (or are lightened from) the Okabe–Ito
// palette, which stays distinguishable with the common forms of colour
// blindness, and status colours are always paired with text, never the only
// signal.

const dark = {
  /** The page behind the panels. */
  background: "#0b0f14",
  /** Panels, diagram boxes, buttons. */
  surface: "#131920",
  /** Hovered and soft-disabled buttons. */
  surfaceSubtle: "#1c242e",
  /**
   * Panel and divider borders, the diagram's dot grid and the empty track of
   * the load and progress bars. Decorative in itself; the bars drawn on the
   * track are contrast pairs.
   */
  border: "#2b3542",
  /** Borders that carry meaning: diagram boxes, edges, button hover. */
  borderStrong: "#6c7889",
  text: "#e6edf3",
  textMuted: "#9ba7b4",
  accent: "#4dabf7",
  accentHover: "#74c0fc",
  /** Text on an accent background. */
  accentText: "#0b0f14",

  // Status, always shown with text as well.
  healthy: "#3fb950",
  degraded: "#e3a82b",
  down: "#a7b1bc",
  downSurface: "#222a33",
  /** Overloaded nodes, retries and the error alert. */
  overloaded: "#ff6b6b",
  overloadedSurface: "#2f1619",

  // Event kinds, shared by the event log and the graphs' markers.
  incident: "#e879b9",
  choice: "#2dd4bf",

  // The graphs' second line colour (the first is the accent), lightened
  // from Okabe–Ito vermillion so it stands out on the dark panel. Lines that
  // share a graph also differ in dash pattern.
  chartVermillion: "#f5793b",
} as const;

export type ColourToken = keyof typeof dark;

const light: Record<ColourToken, string> = {
  background: "#f6f8fa",
  surface: "#ffffff",
  surfaceSubtle: "#eef2f6",
  border: "#d0d7de",
  borderStrong: "#6e7781",
  text: "#1f2328",
  textMuted: "#59636e",
  accent: "#0072b2",
  accentHover: "#005a8c",
  accentText: "#ffffff",

  healthy: "#1a7f37",
  degraded: "#9a6700",
  down: "#424a53",
  downSurface: "#e6eaef",
  overloaded: "#cf222e",
  overloadedSurface: "#ffebe9",

  incident: "#a0457a",
  choice: "#007a5a",

  // Okabe–Ito as published.
  chartVermillion: "#d55e00",
};

export type Theme = "dark" | "light";
export type Palette = Readonly<Record<ColourToken, string>>;

export const themes: Readonly<Record<Theme, Palette>> = { dark, light };

/** A first visit always opens dark. */
export const DEFAULT_THEME: Theme = "dark";

/**
 * The localStorage key that remembers the visitor's theme. Here rather than
 * in theme.ts, so index.html's pre-paint script can be checked against it
 * from Node (tests/share-metadata.test.ts).
 */
export const THEME_STORAGE_KEY = "systemsim-theme";

/** `textMuted` → `--colour-text-muted`, the custom property tokens.css defines. */
export function cssVariableName(token: ColourToken): string {
  return `--colour-${token.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}
