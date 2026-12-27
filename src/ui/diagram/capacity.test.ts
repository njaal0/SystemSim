import { describe, expect, it } from "vitest";

import { cacheAnsweredShare, capacityLabel, capacityText, formatShare, warmthLabel } from "./capacity.ts";

describe("capacityLabel", () => {
  it("counts app servers, with the singular for one", () => {
    expect(capacityLabel({ type: "appServer", config: { servers: 4 }, state: {} })).toBe("4 servers");
    expect(capacityLabel({ type: "appServer", config: { servers: 1 }, state: {} })).toBe("1 server");
  });

  it("counts database cores, with the singular for one", () => {
    expect(capacityLabel({ type: "database", config: { cores: 2 }, state: {} })).toBe("2 cores");
    expect(capacityLabel({ type: "database", config: { cores: 1 }, state: {} })).toBe("1 core");
    expect(capacityLabel({ type: "database", config: { cores: 64 }, state: {} })).toBe("64 cores");
  });

  it("shows a cache's configured best case and its warmth before there are metrics", () => {
    const cache = (warmth: unknown) => capacityLabel({ type: "cache", config: { hitRate: 0.9 }, state: { warmth } });
    expect(cache(0.35)).toBe("max 90% hits, 35% warm");
    expect(cache(0)).toBe("max 90% hits, cold");
    expect(cache(1)).toBe("max 90% hits, warm");
  });

  it("shows only the hit rate when the cache's warmth is missing or malformed", () => {
    for (const state of [undefined, null, {}, { warmth: "warm" }, { warmth: Number.NaN }, { warmth: 2 }, 5]) {
      expect(capacityLabel({ type: "cache", config: { hitRate: 0.9 }, state })).toBe("max 90% hits");
    }
  });

  it("shows the share of requests a cache answered itself, from served and forwarded", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 1 } };
    const up = { status: "up", factor: 1 } as const;
    expect(capacityLabel(node, { servedRps: 1000, forwardedRps: 270, health: up })).toBe("answers 73%, warm");
    expect(capacityLabel({ ...node, state: { warmth: 0.35 } }, { servedRps: 1000, forwardedRps: 690, health: up })).toBe(
      "answers 31%, 35% warm",
    );
    expect(capacityLabel(node, { servedRps: 1000, forwardedRps: 1000, health: up })).toBe("answers 0%, warm");
    expect(capacityLabel(node, { servedRps: 1000, forwardedRps: 0, health: up })).toBe("answers 100%, warm");
  });

  it("never rounds a small share to 0% or a large one to 100%", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 1 } };
    expect(capacityLabel(node, { servedRps: 1000, forwardedRps: 999.9 })).toBe("answers 1%, warm");
    expect(capacityLabel(node, { servedRps: 1000, forwardedRps: 0.1 })).toBe("answers 99%, warm");
  });

  it("shows a down cache as answering nothing, with or without metrics", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 0 } };
    expect(capacityLabel(node, { servedRps: 950, forwardedRps: 950, health: { status: "down", factor: 1 } })).toBe("answers 0%, cold");
    expect(capacityLabel(node, { servedRps: 0, forwardedRps: 0, health: { status: "down", factor: 1 } })).toBe("answers 0%, cold");
    expect(capacityLabel({ ...node, health: { status: "down", factor: 1 } })).toBe("answers 0%, cold");
    expect(capacityLabel(node, { servedRps: 0, forwardedRps: 0, health: { status: "degraded", factor: 0 } })).toBe(
      "answers 0%, cold",
    );
  });

  it("falls back to the best case, without throwing, for zero or malformed metrics", () => {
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
      expect(() => capacityLabel(node, metrics as never)).not.toThrow();
    }
    for (const metrics of malformed.slice(0, 10)) {
      expect(capacityLabel(node, metrics as never)).toBe("max 90% hits, warm");
    }
    // A malformed health is ignored; the measure still shows.
    expect(capacityLabel(node, malformed[10] as never)).toBe("answers 90%, warm");
  });

  it("clamps odd but finite metrics into 0-100%", () => {
    expect(cacheAnsweredShare({ servedRps: 100, forwardedRps: 150 })).toBe(0);
    expect(cacheAnsweredShare({ servedRps: 100, forwardedRps: -50 })).toBe(1);
    expect(cacheAnsweredShare({ servedRps: 100, forwardedRps: 25 })).toBe(0.75);
  });

  it("describes a cache for screen readers in a full phrase", () => {
    const node = { type: "cache", config: { hitRate: 0.9 }, state: { warmth: 0.35 } };
    expect(capacityText(node)?.description).toBe("has a configured hit rate of 90% and is 35% warm");
    expect(capacityText(node, { servedRps: 1000, forwardedRps: 690 })?.description).toBe(
      "answers 31% of requests and is 35% warm",
    );
    expect(capacityText({ ...node, state: {} }, { servedRps: 1000, forwardedRps: 690 })?.description).toBe(
      "answers 31% of requests",
    );
    expect(capacityText({ type: "appServer", config: { servers: 4 }, state: {} })?.description).toBe("4 servers");
  });

  it("keeps the longest realistic cache lines short enough for the 160-unit box", () => {
    // jsdom cannot measure text. system-ui at 13 px is about 7 units per
    // character, and the text starts 10 units in, so 21 characters (147
    // units) is the most that fits. A share or warmth below 1 never shows
    // as 100%, and a cache answers at most hitRate × warmth of its requests,
    // so "answers 100%" only comes with "warm".
    const longest = [
      capacityLabel({ type: "cache", config: { hitRate: 0.9 }, state: { warmth: 0.99 } }, { servedRps: 1, forwardedRps: 0.01 }),
      capacityLabel({ type: "cache", config: { hitRate: 1 }, state: { warmth: 0 } }),
      capacityLabel({ type: "cache", config: { hitRate: 1 }, state: { warmth: 1 } }),
      capacityLabel({ type: "cache", config: { hitRate: 1 }, state: { warmth: 1 } }, { servedRps: 1, forwardedRps: 0 }),
    ];
    expect(longest).toEqual(["answers 99%, 99% warm", "max 100% hits, cold", "max 100% hits, warm", "answers 100%, warm"]);
    for (const label of longest) expect(label?.length ?? 0).toBeLessThanOrEqual(21);
  });

  it("shows nothing for a load balancer or an unknown type", () => {
    expect(capacityLabel({ type: "loadBalancer", config: { latencyMs: 1 }, state: {} })).toBeUndefined();
    expect(capacityLabel({ type: "queue", config: { servers: 4 }, state: {} })).toBeUndefined();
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
      for (const type of ["appServer", "database", "cache"]) {
        expect(capacityLabel({ type, config, state: { warmth: 0.5 } })).toBeUndefined();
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
