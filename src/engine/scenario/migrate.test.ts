import { describe, expect, it } from "vitest";

import { CURRENT_FORMAT_VERSION, migrateToCurrent, migrations, type Migration } from "./migrate.ts";

describe("migrateToCurrent", () => {
  it("has no migrations while version 1 is current", () => {
    expect(CURRENT_FORMAT_VERSION).toBe(1);
    expect(Object.keys(migrations)).toEqual([]);
  });

  it("returns version 1 data unchanged", () => {
    const input = { formatVersion: 1, id: "anything", extra: [1, 2, 3] };
    const result = migrateToCurrent(input);
    expect(result).toEqual({ ok: true, data: input });
    if (result.ok) expect(result.data).toBe(input);
  });

  it.each([
    [undefined],
    [null],
    [42],
    ["scenario"],
    [[{ formatVersion: 1 }]],
    [new Map([["formatVersion", 1]])],
    [new (class Scenario { formatVersion = 1; })()],
  ])("rejects non-object input %o", (input) => {
    const result = migrateToCurrent(input);
    expect(result).toEqual({ ok: false, errors: [{ path: "", message: "scenario must be a JSON object" }] });
  });

  it("accepts an object with a null prototype", () => {
    const input = Object.assign(Object.create(null) as Record<string, unknown>, { formatVersion: 1 });
    expect(migrateToCurrent(input).ok).toBe(true);
  });

  it("rejects a missing version", () => {
    expect(migrateToCurrent({ id: "x" })).toEqual({
      ok: false,
      errors: [{ path: "formatVersion", message: "missing format version" }],
    });
  });

  it.each([
    [1.5, "1.5"],
    [0, "0"],
    [-1, "-1"],
    ["1", '"1"'],
    [null, "null"],
    [true, "true"],
    [1n, "1n"],
    [{ major: 1 }, "a value of type object"],
    [Object.create(null) as object, "a value of type object"],
  ])("rejects the invalid version %o", (version, shown) => {
    expect(migrateToCurrent({ formatVersion: version })).toEqual({
      ok: false,
      errors: [{ path: "formatVersion", message: `format version must be a positive integer, got ${shown}` }],
    });
  });

  it("rejects a version from the future", () => {
    expect(migrateToCurrent({ formatVersion: 2 })).toEqual({
      ok: false,
      errors: [{ path: "formatVersion", message: "format version 2 is newer than this engine supports (1)" }],
    });
  });
});

describe("migrateToCurrent with a fake migration table", () => {
  /** Format 2 renames `title` to `name`. Builds a new object instead of changing the old one. */
  const renameTitle: Migration = (v1) => {
    const { title, ...rest } = v1;
    return { ...rest, formatVersion: 2, name: title };
  };

  it("applies a migration from format 1 to 2", () => {
    const result = migrateToCurrent({ formatVersion: 1, title: "Shop", other: 7 }, { 1: renameTitle }, 2);
    expect(result).toEqual({ ok: true, data: { formatVersion: 2, name: "Shop", other: 7 } });
  });

  it("applies several migrations in order", () => {
    const addTags: Migration = (v2) => ({ ...v2, formatVersion: 3, tags: [] });
    const result = migrateToCurrent({ formatVersion: 1, title: "Shop" }, { 1: renameTitle, 2: addTags }, 3);
    expect(result).toEqual({ ok: true, data: { formatVersion: 3, name: "Shop", tags: [] } });
  });

  it("does not run any migration on data that is already current", () => {
    const input = { formatVersion: 2, name: "Shop" };
    const result = migrateToCurrent(input, { 1: renameTitle }, 2);
    expect(result.ok && result.data).toBe(input);
  });

  it("reports a gap in the table", () => {
    const result = migrateToCurrent({ formatVersion: 1, title: "Shop" }, { 1: renameTitle }, 3);
    expect(result).toEqual({
      ok: false,
      errors: [{ path: "formatVersion", message: "no migration from format version 2 to 3" }],
    });
  });

  it("reports a migration that throws, naming the step, without throwing itself", () => {
    const broken: Migration = () => {
      throw new Error("boom");
    };
    let result: ReturnType<typeof migrateToCurrent> | undefined;
    expect(() => {
      result = migrateToCurrent({ formatVersion: 1 }, { 1: broken }, 2);
    }).not.toThrow();
    expect(result).toEqual({
      ok: false,
      errors: [{ path: "", message: "migration from format 1 to 2 failed: Error: boom" }],
    });
  });

  it("does not mutate its input", () => {
    const nested = Object.freeze({ servers: 2, list: Object.freeze([1, 2]) });
    const input = Object.freeze({ formatVersion: 1, title: "Shop", config: nested });
    // Writing to a frozen object throws in strict-mode code, so any mutation
    // along the way would turn the result into an error.
    const result = migrateToCurrent(input, { 1: renameTitle }, 2);
    expect(result).toEqual({ ok: true, data: { formatVersion: 2, name: "Shop", config: { servers: 2, list: [1, 2] } } });
    expect(input).toEqual({ formatVersion: 1, title: "Shop", config: { servers: 2, list: [1, 2] } });
  });
});
