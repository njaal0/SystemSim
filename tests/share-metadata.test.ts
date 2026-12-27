// Checks the tags in index.html that search engines, link previews (Open
// Graph and Twitter cards) and browser tabs read. Nothing runs them in the
// app, so without this test a typo would only show when a link is shared.

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, THEME_STORAGE_KEY, themes } from "../src/ui/tokens.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");

const SITE_URL = "https://systemsim.njaalnordal.no/";
const IMAGE_URL = `${SITE_URL}og-image.png`;

/** The attributes of every tag with the given name, e.g. all <meta> tags. */
function tags(name: string): Record<string, string>[] {
  const found: Record<string, string>[] = [];
  for (const [, attributes = ""] of html.matchAll(new RegExp(`<${name}\\s([^>]*?)/?>`, "gs"))) {
    found.push(Object.fromEntries([...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key = "", value = ""]) => [key, value])));
  }
  return found;
}

/** The content of the one <meta> whose `name` or `property` is `key`. */
function meta(key: string): string | undefined {
  const matches = tags("meta").filter((tag) => tag["name"] === key || tag["property"] === key);
  expect(matches, `<meta> tags for ${key}`).toHaveLength(1);
  return matches[0]?.["content"];
}

/**
 * The width and height of a PNG file. They are 4-byte big-endian numbers at
 * bytes 16 and 20, inside the IHDR chunk that must come right after the
 * 8-byte signature, so both are checked first.
 */
function pngSize(file: string): { width: number; height: number } {
  const png = fs.readFileSync(file);
  expect(png.subarray(0, 8), `${file} starts with the PNG signature`).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  expect(png.toString("latin1", 12, 16), `${file} has IHDR as its first chunk`).toBe("IHDR");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";

describe("index.html share metadata", () => {
  it("has a title that fits a search result (under 60 characters) and names the app", () => {
    expect(title).toMatch(/^SystemSim/);
    expect(title.length).toBeLessThan(60);
  });

  it("has a description of 150 characters or fewer", () => {
    const description = meta("description") ?? "";
    expect(description.length).toBeGreaterThan(50);
    expect(description.length).toBeLessThanOrEqual(150);
  });

  it("has a canonical link to the live site", () => {
    const canonical = tags("link").filter((tag) => tag["rel"] === "canonical");
    expect(canonical).toEqual([{ rel: "canonical", href: SITE_URL }]);
  });

  it("has the Open Graph tags, with the share image as an absolute https URL", () => {
    expect(meta("og:type")).toBe("website");
    expect(meta("og:title")).toBe(title);
    expect(meta("og:description")).toBe(meta("description"));
    expect(meta("og:url")).toBe(SITE_URL);
    expect(meta("og:image")).toBe(IMAGE_URL);
    expect(new URL(meta("og:image") ?? "").protocol).toBe("https:");
    expect(meta("og:image:width")).toBe("1200");
    expect(meta("og:image:height")).toBe("630");
    expect(meta("og:image:alt")?.length).toBeGreaterThan(20);
  });

  it("has the Twitter card tags, with the same title, description and image", () => {
    expect(meta("twitter:card")).toBe("summary_large_image");
    expect(meta("twitter:title")).toBe(title);
    expect(meta("twitter:description")).toBe(meta("description"));
    expect(meta("twitter:image")).toBe(IMAGE_URL);
  });

  it("takes its theme colour from the default (dark) theme's tokens", () => {
    expect(DEFAULT_THEME).toBe("dark");
    expect(meta("theme-color")).toBe(themes.dark.background);
  });

  it("sets the remembered theme before the first paint, with the same storage key as the app", () => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, body = ""]) => body);
    expect(scripts).toHaveLength(1);
    const [script = ""] = scripts;
    expect(script).toContain(`localStorage.getItem("${THEME_STORAGE_KEY}")`);
    expect(script).toContain('=== "light"');
    // It also sets the browser's UI colour, to the light background in tokens.ts.
    expect(script).toContain(`"${themes.light.background}"`);
    // In <head>, after the theme-color tag it changes and before the app (and
    // the stylesheets the build adds with it).
    expect(html.indexOf("<script>")).toBeGreaterThan(html.indexOf('<meta name="theme-color"'));
    expect(html.indexOf("<script>")).toBeLessThan(html.indexOf("</head>"));
    expect(html.indexOf("<script>")).toBeLessThan(html.indexOf('<script type="module"'));
  });

  it("links an SVG favicon and a PNG fallback that exist in public/", () => {
    const icons = tags("link").filter((tag) => tag["rel"] === "icon");
    expect(icons.map((icon) => icon["type"])).toEqual(["image/svg+xml", "image/png"]);
    for (const icon of icons) {
      const href = icon["href"] ?? "";
      expect(href).toMatch(/^\/[\w.-]+$/);
      expect(fs.existsSync(path.join(repoRoot, "public", href)), `public${href}`).toBe(true);
    }
  });

  it("has the share image in public/ at the size the tags declare, so the build serves it at the og:image URL", () => {
    expect(pngSize(path.join(repoRoot, "public", "og-image.png"))).toEqual({ width: 1200, height: 630 });
  });

  it("has the PNG favicon at the 32 × 32 its link declares", () => {
    const png = tags("link").find((tag) => tag["rel"] === "icon" && tag["type"] === "image/png");
    expect(png?.["sizes"]).toBe("32x32");
    expect(pngSize(path.join(repoRoot, "public", "favicon-32.png"))).toEqual({ width: 32, height: 32 });
  });

  it("has a CNAME in public/, which the build copies, naming the same host as the canonical URL", () => {
    expect(fs.readFileSync(path.join(repoRoot, "public", "CNAME"), "utf8").trim()).toBe(new URL(SITE_URL).host);
  });
});
