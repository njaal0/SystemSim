// Keeps the assumptions page honest against the documents it summarises.
//
// - Every entry quotes a phrase from its source document, and the phrase
//   must really be there, so a reworded source fails until the entry is
//   reviewed. This proves the source still contains the phrase, not that
//   the entry says the same thing as the source: that is for review.
// - ADR 0002's "Known simplifications" list is read from the ADR itself, and
//   each bullet must be covered by exactly one entry (and each entry that
//   quotes the list by exactly one bullet). Adding a simplification to the
//   ADR without adding it to the page fails here.
// - ADR 0004's consequences are bold-named paragraphs. Each one is either an
//   approximation a visitor should know about, and then covered by an entry,
//   or listed here as not one; a new named paragraph fails until it is
//   sorted into one of the two.
// - CLAUDE.md's "Assumptions page notes": each note must be covered, unless
//   it says all its items are in ADR 0002 (then the check above covers it).

import { describe, expect, it } from "vitest";

import claudeMd from "../../../CLAUDE.md?raw";
import adr0002 from "../../../docs/adr/0002-flow-based-engine.md?raw";
import adr0004 from "../../../docs/adr/0004-end-to-end-latency.md?raw";
import { ASSUMPTION_SECTIONS, type Assumption, type AssumptionSource } from "./content.ts";

const SOURCES: Record<AssumptionSource, string> = {
  "ADR 0002": adr0002,
  "ADR 0004": adr0004,
  "CLAUDE.md": claudeMd,
};

const entries: readonly Assumption[] = ASSUMPTION_SECTIONS.flatMap((section) => section.entries);

/** Collapses runs of whitespace, so a phrase may cross a line break in the source. */
function squash(text: string): string {
  return text.replace(/\s+/g, " ");
}

/**
 * The bullets nested ("  - ") under the line that contains `heading`, read
 * up to the next top-level bullet ("- ") or heading. Blank lines are
 * skipped, and a line indented further than the bullets continues the
 * bullet above it. Any other line throws, so a bullet after an unexpected
 * line cannot be missed quietly.
 */
function nestedBullets(markdown: string, heading: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.includes(heading));
  if (start === -1) throw new Error(`"${heading}" not found`);
  const bullets: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("- ") || line.startsWith("#")) break;
    if (line.trim() === "") continue;
    if (line.startsWith("  - ")) {
      bullets.push(line.slice(4));
    } else if (line.startsWith("    ") && bullets.length > 0) {
      bullets[bullets.length - 1] += ` ${line.trim()}`;
    } else {
      throw new Error(`Unexpected line under "${heading}": ${line}`);
    }
  }
  return bullets;
}

/** The top-level bullets ("- ") in the section that starts with `heading` and ends at the next "## " heading. */
function sectionBullets(markdown: string, heading: string): string[] {
  const start = markdown.indexOf(heading);
  if (start === -1) throw new Error(`"${heading}" not found`);
  const rest = markdown.slice(start + heading.length);
  const end = rest.search(/^## /m);
  const section = end === -1 ? rest : rest.slice(0, end);
  return section
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2));
}

/** For each bullet, the ids of the entries whose phrase it contains. */
function entriesPerBullet(bullets: readonly string[], candidates: readonly Assumption[]): string[][] {
  return bullets.map((bullet) =>
    candidates.filter((entry) => squash(bullet).includes(squash(entry.sourcePhrase))).map((entry) => entry.id),
  );
}

describe("assumptions content", () => {
  it("has unique entry and section ids, and no empty sections", () => {
    const ids = [...ASSUMPTION_SECTIONS.map((section) => section.id), ...entries.map((entry) => entry.id)];
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of ASSUMPTION_SECTIONS) expect(section.entries.length, section.id).toBeGreaterThan(0);
  });

  it("keeps each entry short: a heading and a sentence or two", () => {
    for (const entry of entries) {
      expect(entry.heading.length, entry.id).toBeLessThanOrEqual(60);
      expect(entry.text.length, entry.id).toBeLessThanOrEqual(320);
      expect(entry.text.split(/[.:!?] /).length, entry.id).toBeLessThanOrEqual(3);
    }
  });

  it("quotes every entry's source word for word", () => {
    for (const entry of entries) {
      expect(squash(SOURCES[entry.source]), `${entry.id} in ${entry.source}`).toContain(squash(entry.sourcePhrase));
    }
  });

  describe("ADR 0002's Known simplifications", () => {
    const bullets = nestedBullets(adr0002, "Known simplifications to list on the assumptions page:");
    const fromAdr0002 = entries.filter((entry) => entry.source === "ADR 0002");

    it("are read from the ADR", () => {
      // A floor, so a broken parser cannot pass by finding nothing.
      expect(bullets.length).toBeGreaterThanOrEqual(12);
      expect(bullets[0]).toMatch(/^An app server does not hold a thread/);
    });

    it("each have exactly one entry on the page", () => {
      const perBullet = entriesPerBullet(bullets, fromAdr0002);
      bullets.forEach((bullet, index) => {
        expect(perBullet[index], bullet).toHaveLength(1);
      });
    });

    it("have as many entries as bullets: no entry quotes the list twice", () => {
      const listText = squash(bullets.join("\n"));
      const quotingTheList = fromAdr0002.filter((entry) => listText.includes(squash(entry.sourcePhrase)));
      expect(quotingTheList).toHaveLength(bullets.length);
    });
  });

  describe("ADR 0004's approximations", () => {
    // The consequences, each a bullet that starts with its bold name, e.g. "**The clamp case.**".
    const consequences = sectionBullets(adr0004, "## Consequences");
    const named = new Map(
      consequences.flatMap((bullet) => {
        const name = /^\*\*([^*]+)\*\*/.exec(bullet)?.[1];
        return name === undefined ? [] : [[name, bullet] as const];
      }),
    );
    // Approximations a visitor should know about: each needs an entry.
    const approximations = [
      "The p99 is conservative.",
      "The fit is an assumption.",
      "The clamp case.",
      "No successful requests.",
      "Retries on paths.",
    ];
    // Named consequences that are not approximations a visitor needs.
    const notForVisitors = [
      "Per-class node latency.", // how the latency is worked out, not a simplification
      "Edge cases.", // routes with no traffic; the down-cache bypass is in ADR 0002's list
      "Graph size.", // a cap the scenarios stay far below
    ];
    const fromAdr0004 = entries.filter((entry) => entry.source === "ADR 0004");

    function coveringEntries(text: string): string[] {
      return fromAdr0004.filter((entry) => squash(text).includes(squash(entry.sourcePhrase))).map((entry) => entry.id);
    }

    it("are read from the ADR", () => {
      expect(named.size).toBeGreaterThanOrEqual(approximations.length + notForVisitors.length);
    });

    it("are each sorted: an approximation for visitors or not, never both", () => {
      for (const name of named.keys()) {
        expect([...approximations, ...notForVisitors], name).toContain(name);
      }
      for (const name of [...approximations, ...notForVisitors]) expect([...named.keys()], name).toContain(name);
      expect(approximations.filter((name) => notForVisitors.includes(name))).toEqual([]);
    });

    it("are each covered by an entry", () => {
      for (const name of approximations) {
        expect(coveringEntries(named.get(name) ?? ""), name).not.toHaveLength(0);
      }
    });

    it("include the context's point that percentiles are pieced together", () => {
      const context = adr0004.split("\n").find((line) => line.includes("the percentiles have to be put together"));
      expect(coveringEntries(context ?? "")).not.toHaveLength(0);
    });
  });

  describe("CLAUDE.md's assumptions page notes", () => {
    const notes = sectionBullets(claudeMd, "## Known follow-ups").filter((bullet) =>
      bullet.startsWith("**Assumptions page notes"),
    );

    it("are read from CLAUDE.md", () => {
      expect(notes.length).toBeGreaterThanOrEqual(1);
    });

    // A note marked "(all in ADR 0002)" paraphrases the ADR, so it cannot be
    // matched word for word. Each of its items is paired with an entry here
    // instead, so an item added to the note cannot pass unnoticed.
    it("have an entry for every item of a note that says it is all in ADR 0002", () => {
      const itemEntries: Readonly<Record<string, string>> = {
        "a read replica does no work": "replica-for-free",
        "cache invalidation follows the share of writes": "cache-invalidation",
        "turned-away visitors never come back": "shed-visitors-gone",
        "a node splits each request class equally": "equal-split",
      };
      const items = notes
        .filter((note) => note.includes("(all in ADR 0002)"))
        .flatMap((note) => note.replace(/^.*?\(all in ADR 0002\):?/, "").split(/;|(?<=\.) (?=[A-Z])/))
        .map((item) => item.trim());

      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        const known = Object.keys(itemEntries).filter((phrase) => item.includes(phrase));
        expect(known, item).toHaveLength(1);
        expect(entries.map((entry) => entry.id), item).toContain(itemEntries[known[0] ?? ""]);
      }
    });

    it("are each covered: by an entry, or by the ADR 0002 check when the note says so", () => {
      const fromClaude = entries.filter((entry) => entry.source === "CLAUDE.md");
      for (const note of notes) {
        if (note.includes("(all in ADR 0002)")) continue;
        // Each sentence of the note is covered by an entry that quotes it.
        const sentences = note
          .replace(/^\*\*[^*]+\*\*\s*/, "")
          .split(/(?<=\.) (?=[A-Z])/);
        const perSentence = sentences.map((sentence) =>
          fromClaude.filter((entry) => sentence.includes(entry.sourcePhrase)),
        );
        expect(perSentence.length, note).toBeGreaterThan(0);
        sentences.forEach((sentence, index) => {
          expect(perSentence[index], sentence).not.toHaveLength(0);
        });
      }
    });
  });
});
