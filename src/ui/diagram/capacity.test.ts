import { describe, expect, it } from "vitest";

import { cacheAnsweredShare, capacityText, type CapacityMetrics, type CapacityNode, formatShare, warmthLabel } from "./capacity.ts";
import { NODE_TEXT_MAX_CHARS } from "./layout.ts";

/** The short form of the capacity line, as the node box shows it. */
function labelOf(node: CapacityNode, metrics?: CapacityMetrics): string | undefined {
  return capacityText(node, metrics)?.label;
}

describe("capacityText", () => {
  it("counts app servers, with the singular for one", () => {
    expect(labelOf({ type: "appServer", config: { servers: 4 }, state: {} })).toBe("4 servers");
    expect(labelOf({ type: "appServer", config: { servers: 1 }, state: {} })).toBe("1 server");
  });

  it("counts database cores, with the singular for one", () => {
    expect(labelOf({ type: "database", config: { cores: 2 }, state: {} })).toBe("2 cores");
    expect(labelOf({ type: "database", config: { cores: 1 }, state: {} })).toBe("1 core");
    expect(labelOf({ type: "database", config: { cores: 64 }, state: {} })).toBe("64 cores");
  });

  it("counts a read replica's cores like the database's", () => {
    expect(labelOf({ type: "readReplica", config: { cores: 2 }, state: {} })).toBe("2 cores");
    expect(labelOf({ type: "readReplica", config: { cores: 1 }, state: {} })).toBe("1 core");
  });

  it.each(["database", "readReplica"])("shows how much of a %s's capacity is wasted, only while some is", (type) => {
    const node = { type, config: { cores: 4 }, state: {} };
    expect(capacityText(node, { wastedShare: 0.85 })).toEqual({
      label: "4 cores, 85% wasted",
      description: "4 cores, 85% of its time spent on requests that had already timed out",
    });
    expect(labelOf({ ...node, config: { cores: 1 } }, { wastedShare: 0.999 })).toBe("1 core, 99% wasted");
    const nothing: unknown[] = [undefined, null, {}, 5, ...[0, -0.1, 1.5, "85%", Number.NaN].map((wastedShare) => ({ wastedShare }))];
    for (const metrics of nothing) {
      expect(capacityText(node, metrics as never)).toEqual({ label: "4 cores", description: "4 cores" });
    }
  });

  it("keeps the longest wasted line within the limit, at the 64 cores an upgrade can reach", () => {
    const longest = labelOf({ type: "database", config: { cores: 64 }, state: {} }, { wastedShare: 1 });
    expect(longest).toBe("64 cores, 100% wasted");
    expect(longest?.length ?? 0).toBeLessThanOrEqual(NODE_TEXT_MAX_CHARS);
  });

  it("shows a load balancer's shedding only while it turns reads away", () => {
    const lb = (shedReadShare: unknown) => capacityText({ type: "loadBalancer", config: { latencyMs: 1, shedReadShare }, state: {} });
    expect(lb(0.6)).toEqual({
      label: "sheds 60% of reads",
      description: "turns away 60% of reads at once; every write goes through",
    });
    // Never rounded to 0% or 100% unless it is exactly that.
    expect(lb(0.001)?.label).toBe("sheds 1% of reads");
    expect(lb(1)?.label).toBe("sheds 100% of reads");
    for (const nothing of [0, undefined, -0.1, 1.5, "60%", Number.NaN]) expect(lb(nothing)).toBeUndefined();
  });

  it("shows a dash for what a cache answers, and its warmth, before there are metrics", () => {
    const cache = (warmth: unknown) => labelOf({ type: "cache", config: { hitRate: 0.9 }, state: { warmth } });
    expect(cache(0.35)).toBe("answers –, 35% warm");
    expect(cache(0)).toBe("answers –, cold");
    expect(cache(1)).toBe("answers –, warm");
  });

  it("leaves out the warmth when it is missing or malformed", () => {
    for (const state of [undefined, null, {}, { warmth: "warm" }, { warmth: Number.NaN }, { warmth: 2 }, 5]) {
      expect(labelOf({ type: "cache", config: { hitRate: 0.9 }, state })).toBe("answers –");
    }
  });

  it("shows the share of requests a cache answered itself, from served and forwarded", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 1 } };
    const up = { status: "up", factor: 1 } as const;
    expect(labelOf(node, { servedRps: 1000, forwardedRps: 270, health: up })).toBe("answers 73%, warm");
    expect(labelOf({ ...node, state: { warmth: 0.35 } }, { servedRps: 1000, forwardedRps: 690, health: up })).toBe(
      "answers 31%, 35% warm",
    );
    expect(labelOf(node, { servedRps: 1000, forwardedRps: 1000, health: up })).toBe("answers 0%, warm");
    expect(labelOf(node, { servedRps: 1000, forwardedRps: 0, health: up })).toBe("answers 100%, warm");
  });

  it("never rounds a small share to 0% or a large one to 100%", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 1 } };
    expect(labelOf(node, { servedRps: 1000, forwardedRps: 999.9 })).toBe("answers 1%, warm");
    expect(labelOf(node, { servedRps: 1000, forwardedRps: 0.1 })).toBe("answers 99%, warm");
  });

  it("shows a down cache as answering nothing, with or without metrics", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 0 } };
    expect(labelOf(node, { servedRps: 950, forwardedRps: 950, health: { status: "down", factor: 1 } })).toBe("answers 0%, cold");
    expect(labelOf(node, { servedRps: 0, forwardedRps: 0, health: { status: "down", factor: 1 } })).toBe("answers 0%, cold");
    expect(labelOf({ ...node, health: { status: "down", factor: 1 } })).toBe("answers 0%, cold");
    expect(labelOf(node, { servedRps: 0, forwardedRps: 0, health: { status: "degraded", factor: 0 } })).toBe(
      "answers 0%, cold",
    );
  });

  it("shows a dash, without throwing, for zero or malformed metrics", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 1 } };
    const malformed: unknown[] = [
      undefined,
      null,
      {},
      { servedRps: 0, forwardedRps: 0 },
      { servedRps: -5, forwardedRps: 0 },
      { servedRps: Number.NaN, forwardedRps: 0 },
      { servedRps: Number.POSITIVE_INFINITY, forwardedRps: 0 },
      { servedRps: 100, forwardedRps: Number.NaN },
      { servedRps: 100 },
      { servedRps: "100", forwardedRps: "10" },
      { servedRps: 100, forwardedRps: 10, health: "up" },
    ];
    for (const metrics of malformed) {
      expect(() => labelOf(node, metrics as never)).not.toThrow();
    }
    for (const metrics of malformed.slice(0, 10)) {
      expect(labelOf(node, metrics as never)).toBe("answers –, warm");
    }
    // A malformed health is ignored; the measure still shows.
    expect(labelOf(node, malformed[10] as never)).toBe("answers 90%, warm");
  });

  it("clamps odd but finite metrics into 0-100%", () => {
    expect(cacheAnsweredShare({ servedRps: 100, forwardedRps: 150 })).toBe(0);
    expect(cacheAnsweredShare({ servedRps: 100, forwardedRps: -50 })).toBe(1);
    expect(cacheAnsweredShare({ servedRps: 100, forwardedRps: 25 })).toBe(0.75);
  });

  it("describes a cache for screen readers in a full phrase", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 0.35 } };
    expect(capacityText(node)?.description).toBe("has answered nothing yet and is 35% warm");
    expect(capacityText(node, { servedRps: 1000, forwardedRps: 690 })?.description).toBe(
      "answers 31% of requests and is 35% warm",
    );
    expect(capacityText({ ...node, state: {} }, { servedRps: 1000, forwardedRps: 690 })?.description).toBe(
      "answers 31% of requests",
    );
    expect(capacityText({ type: "appServer", config: { servers: 4 }, state: {} })?.description).toBe("4 servers");
  });

  it("keeps the longest realistic cache lines within the character limit the node box is sized for", () => {
    // jsdom cannot measure text, so the limit is in characters: layout.ts
    // derives the box width from NODE_TEXT_MAX_CHARS (21), and the browser
    // tests (e2e/layout.spec.ts) check these labels fit in a real box. A
    // share or warmth below 1 never shows as 100%, and a cache answers at
    // most hitRate × warmth of its requests, so "answers 100%" only comes
    // with "warm".
    const longest = [
      labelOf({ type: "cache", config: { hitRate: 0.9 }, state: { warmth: 0.99 } }, { servedRps: 1, forwardedRps: 0.01 }),
      labelOf({ type: "cache", config: { hitRate: 1 }, state: { warmth: 0.99 } }),
      labelOf({ type: "cache", config: { hitRate: 1 }, state: { warmth: 0 } }),
      labelOf({ type: "cache", config: { hitRate: 1 }, state: { warmth: 1 } }, { servedRps: 1, forwardedRps: 0 }),
    ];
    expect(longest).toEqual(["answers 99%, 99% warm", "answers –, 99% warm", "answers –, cold", "answers 100%, warm"]);
    for (const label of longest) expect(label?.length ?? 0).toBeLessThanOrEqual(NODE_TEXT_MAX_CHARS);
  });

  it("keeps the longest shedding line short enough for the box", () => {
    const longest = labelOf({ type: "loadBalancer", config: { shedReadShare: 1 }, state: {} });
    expect(longest).toBe("sheds 100% of reads");
    expect(longest?.length ?? 0).toBeLessThanOrEqual(NODE_TEXT_MAX_CHARS);
  });

  it("shows nothing for a load balancer or an unknown type", () => {
    expect(labelOf({ type: "loadBalancer", config: { latencyMs: 1 }, state: {} })).toBeUndefined();
    expect(labelOf({ type: "queue", config: { servers: 4 }, state: {} })).toBeUndefined();
  });

  it("shows nothing, and does not throw, for a missing or malformed config", () => {
    const malformed: unknown[] = [
      undefined,
      null,
      "4",
      [],
      {},
      { servers: "4", cores: "2", hitRate: "90%" },
      { servers: 0, cores: 0, hitRate: -0.1 },
      { servers: 2.5, cores: 1.5, hitRate: 1.5 },
      { servers: Number.NaN, cores: Number.POSITIVE_INFINITY, hitRate: Number.NaN },
    ];
    for (const config of malformed) {
      for (const type of ["appServer", "database", "readReplica", "cache", "loadBalancer"]) {
        expect(labelOf({ type, config, state: { warmth: 0.5 } })).toBeUndefined();
      }
    }
  });
});

describe("warmthLabel", () => {
  it("never rounds a partly warm cache to 0% or 100%", () => {
    expect(warmthLabel(0.001)).toBe("1% warm");
    expect(warmthLabel(0.999)).toBe("99% warm");
    expect(warmthLabel(0.5)).toBe("50% warm");
  });

  it("reads anything at or below 0 as cold and at or above 1 as warm", () => {
    expect(warmthLabel(0)).toBe("cold");
    expect(warmthLabel(-1)).toBe("cold");
    expect(warmthLabel(Number.NaN)).toBe("cold");
    expect(warmthLabel(1)).toBe("warm");
  });
});

describe("formatShare", () => {
  it("shows 0% and 100% only for exactly none and all", () => {
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(Number.NaN)).toBe("0%");
    expect(formatShare(0.0001)).toBe("1%");
    expect(formatShare(0.731)).toBe("73%");
    expect(formatShare(0.9999)).toBe("99%");
    expect(formatShare(1)).toBe("100%");
  });
});
