// The design tokens: tokens.css mirrors both palettes in tokens.ts, the other
// stylesheets use only tokens, and the colour pairs the UI draws meet WCAG AA
// contrast in both themes.

import { describe, expect, it } from "vitest";

import tokensCss from "./tokens.css?raw";
import { cssVariableName, DEFAULT_THEME, themes, type ColourToken, type Theme } from "./tokens.ts";

/** Every stylesheet in src/ui except tokens.css, by path, so a new one is checked too. */
const stylesheets = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>("./**/*.css", { query: "?raw", import: "default", eager: true }),
  ).filter(([path]) => path !== "./tokens.css"),
);

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, from 1 (none) to 21 (black on white). */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** WCAG AA: 4.5 for normal text, 3 for large text and graphics (borders, lines, bars). */
const TEXT = 4.5;
const GRAPHIC = 3;

/** [foreground, background, minimum ratio, where it is used] */
const PAIRS: readonly (readonly [ColourToken, ColourToken, number, string])[] = [
  ["text", "background", TEXT, "a choice's status on its card"],
  ["text", "surface", TEXT, "panel text"],
  ["text", "surfaceSubtle", TEXT, "hovered button label"],
  ["text", "downSurface", TEXT, "a down node's text"],
  ["textMuted", "background", TEXT, "section and tile headings, graph key, choice descriptions on their cards"],
  ["textMuted", "surface", TEXT, "header links and tagline, summaries, captions, ticks"],
  ["textMuted", "surfaceSubtle", TEXT, "soft-disabled button label"],
  ["textMuted", "downSurface", TEXT, "a down node's id"],
  ["accent", "background", TEXT, "choice buttons on their cards"],
  ["accent", "surface", TEXT, "choice buttons in the rail, intro links, 'reads only' label"],
  ["accent", "surfaceSubtle", TEXT, "the selected option of a segmented control"],
  ["accentText", "accent", TEXT, "primary buttons"],
  ["accentText", "accentHover", TEXT, "hovered primary button"],
  ["healthy", "surface", TEXT, "'up' on a node"],
  ["degraded", "surface", TEXT, "'degraded' on a node, rejected events"],
  ["down", "downSurface", TEXT, "'DOWN' on a node"],
  ["overloaded", "surface", TEXT, "'overloaded' load text, retries label"],
  ["overloaded", "overloadedSurface", TEXT, "the error alert"],
  ["incident", "surface", TEXT, "incident events and key"],
  ["choice", "surface", TEXT, "choice events and key"],
  ["borderStrong", "surface", GRAPHIC, "node borders, edges, arrowheads"],
  ["accent", "surface", GRAPHIC, "load bar, partial edge, p50, completed and cost lines"],
  ["degraded", "surface", GRAPHIC, "a degraded node's border"],
  ["down", "downSurface", GRAPHIC, "a down node's border"],
  ["overloaded", "surface", GRAPHIC, "an overloaded node's border and bar"],
  ["accent", "border", GRAPHIC, "load bar and tick progress bar on their track"],
  ["overloaded", "border", GRAPHIC, "an overloaded node's bar on its track"],
  ["accent", "background", GRAPHIC, "focus ring on the page"],
  ["accent", "surface", GRAPHIC, "focus ring in a panel"],
  ["chartVermillion", "surface", GRAPHIC, "p99, error and failed lines"],
  ["textMuted", "surface", GRAPHIC, "target and offered lines, axes"],
  ["incident", "surface", GRAPHIC, "incident markers"],
  ["choice", "surface", GRAPHIC, "choice markers"],
];

/** Removes /* comments *\/, so commented-out values are not counted. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

const THEMES = Object.keys(themes) as Theme[];

/**
 * The body of the rule whose selector ends with `[data-theme="<theme>"]`
 * (the dark one also applies on plain :root).
 */
function blockFor(theme: Theme): string {
  const match = new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(stripComments(tokensCss));
  expect(match, `a [data-theme="${theme}"] block in tokens.css`).not.toBeNull();
  return match?.[1] ?? "";
}

/** The names of the custom properties (`--…`) a block of declarations defines. */
function customProperties(block: string): string[] {
  return [...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => String(match[1]));
}

/** The bodies of the plain `:root { … }` rules, which hold what both themes share. */
function sharedBlocks(): string[] {
  return [...stripComments(tokensCss).matchAll(/(?:^|\})\s*:root\s*\{([^}]*)\}/g)].map((match) => String(match[1]));
}

/** The colour custom properties a theme's block defines, by name. */
function colourBlock(theme: Theme): Record<string, string> {
  return Object.fromEntries(
    [...blockFor(theme).matchAll(/(--colour-[a-z-]+)\s*:\s*([^;]+);/g)].map((match) => [
      String(match[1]),
      String(match[2]).trim().toLowerCase(),
    ]),
  );
}

/**
 * A colour written out instead of taken from a token: hex, or a colour
 * function (rgb, hsl, hwb, lab, lch, oklab, oklch, color, color-mix).
 */
const RAW_COLOUR = /#[0-9a-f]{3,8}\b|(?<![-\w])(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;

describe("design tokens", () => {
  it("finds the stylesheets to check", () => {
    expect(Object.keys(stylesheets)).toEqual(
      expect.arrayContaining(["./App.css", "./charts/MetricsCharts.css", "./diagram/ArchitectureDiagram.css"]),
    );
  });

  it("recognises every way of writing a raw colour", () => {
    const raws = [
      "#0072b2",
      "rgb(0 0 0)",
      "rgba(0,0,0,.5)",
      "hsl(0 0% 0%)",
      "hwb(0 0% 0%)",
      "lab(50% 0 0)",
      "lch(50% 0 0)",
      "oklab(0.5 0 0)",
      "oklch(0.5 0 0)",
      "color(srgb 0 0 0)",
      "color-mix(in srgb, red, blue)",
    ];
    for (const raw of raws) {
      expect(`a { color: ${raw}; }`).toMatch(RAW_COLOUR);
    }
    expect("a { color: var(--colour-accent); background-color: var(--colour-surface); }").not.toMatch(RAW_COLOUR);
  });

  it.each(THEMES)("defines every %s colour in tokens.css exactly as in tokens.ts", (theme) => {
    const palette = themes[theme];
    const inTs = Object.fromEntries(
      (Object.keys(palette) as ColourToken[]).map((token) => [cssVariableName(token), palette[token].toLowerCase()]),
    );
    expect(colourBlock(theme)).toEqual(inTs);
  });

  it("sets color-scheme in each theme's block, and makes the default theme apply on :root", () => {
    const css = stripComments(tokensCss);
    for (const theme of THEMES) {
      expect(blockFor(theme), theme).toMatch(new RegExp(`color-scheme:\\s*${theme};`));
    }
    expect(css).toMatch(new RegExp(`:root,\\s*:root\\[data-theme="${DEFAULT_THEME}"\\]\\s*\\{`));
  });

  it("defines the same custom properties in every theme, and none of them in the shared :root block", () => {
    // Catches a token one theme forgets (a shadow, the backdrop), which would
    // silently keep the other theme's value or none.
    const [first, ...others] = THEMES.map((theme) => new Set(customProperties(blockFor(theme))));
    expect(first?.size).toBeGreaterThan(Object.keys(themes[DEFAULT_THEME]).length);
    for (const other of others) expect([...(other ?? [])].sort()).toEqual([...(first ?? [])].sort());

    const shared = sharedBlocks().flatMap(customProperties);
    expect(shared, "the shared block's spacing, radii and fonts were read").toContain("--space-1");
    expect(shared.filter((name) => first?.has(name))).toEqual([]);
  });

  it("uses only defined tokens, and no raw colours, in the other stylesheets", () => {
    const defined = new Set([...stripComments(tokensCss).matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
    for (const [name, css] of Object.entries(stylesheets)) {
      const source = stripComments(css);
      expect(source, `${name} was read`).toMatch(/var\(--colour-/);
      expect(source, name).not.toMatch(RAW_COLOUR);
      for (const match of source.matchAll(/var\((--[a-z0-9-]+)/g)) {
        expect(defined, `${name} uses ${String(match[1])}`).toContain(match[1]);
      }
    }
  });

  it("uses no named colours in the other stylesheets either", () => {
    const named = /(?<![-\w])(white|black|red|green|blue|yellow|orange|purple|pink|brown|gr[ae]y|silver|navy|teal|maroon|olive|lime|aqua|cyan|magenta|fuchsia|crimson|gold)(?![-\w])/i;
    for (const [name, css] of Object.entries(stylesheets)) {
      // Only declaration values, so selectors and property names are ignored.
      const values = [...stripComments(css).matchAll(/[a-z-]+\s*:\s*([^;{}]+)[;}]/g)].map((match) => String(match[1]));
      expect(values.length, `${name} was read`).toBeGreaterThan(0);
      expect(values.filter((value) => named.test(value)), name).toEqual([]);
    }
  });

  describe.each(THEMES)("%s theme contrast", (theme) => {
    it.each(PAIRS)("%s on %s meets %d:1 (%s)", (foreground, background, minimum) => {
      expect(contrast(themes[theme][foreground], themes[theme][background])).toBeGreaterThanOrEqual(minimum);
    });
  });

  it("computes contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});
