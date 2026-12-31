import { describe, expect, it } from "vitest";

import { componentTypeNames, getComponentType, parseComponentConfig } from "./registry.ts";

describe("component registry", () => {
  it("registers the five component types", () => {
    expect(componentTypeNames().sort()).toEqual(["appServer", "cache", "database", "loadBalancer", "readReplica"]);
  });

  it("returns undefined for unknown types, including prototype names", () => {
    expect(getComponentType("queue")).toBeUndefined();
    expect(getComponentType("toString")).toBeUndefined();
    expect(getComponentType("__proto__")).toBeUndefined();
  });

  it("parses a valid config and fills in defaults", () => {
    const result = parseComponentConfig("database", { cores: 8 });
    expect(result).toEqual({
      ok: true,
      config: { cores: 8, serviceTimeMs: { read: 5, write: 10 }, timeoutMs: 5000, storageGb: 100, abandonedWorkShare: 0 },
    });
  });

  it("reports invalid fields with their paths", () => {
    const result = parseComponentConfig("appServer", { serviceTimeMs: { read: -1, write: 10 }, srevers: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const paths = result.errors.map((e) => e.path).sort();
    expect(paths).toEqual(["serviceTimeMs.read", "srevers"]);
    expect(result.errors.find((e) => e.path === "srevers")?.message).toBe("unknown field");
  });

  it.each(["loadBalancer", "cache"])("rejects a %s whose fixed latency reaches its timeout", (type) => {
    const result = parseComponentConfig(type, { latencyMs: 50, timeoutMs: 50 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.path)).toEqual(["timeoutMs"]);
  });

  it("reports an unknown type", () => {
    expect(parseComponentConfig("queue", {})).toEqual({
      ok: false,
      errors: [{ path: "", message: 'unknown component type "queue"' }],
    });
  });

  it("never throws, even for configs whose getters throw", () => {
    const hostile = {
      get cores(): number {
        throw new Error("boom");
      },
    };
    const result = parseComponentConfig("database", hostile);
    expect(result.ok).toBe(false);
  });

  it("rejects non-object configs", () => {
    expect(parseComponentConfig("cache", null).ok).toBe(false);
    expect(parseComponentConfig("cache", 42).ok).toBe(false);
  });
});
