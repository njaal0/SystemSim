import { describe, expect, it } from "vitest";

import { carriesEveryClass, insertOnLimitedEdgeError } from "./edgeClasses.ts";

describe("carriesEveryClass", () => {
  it("is true without classes, or with a list that names every class", () => {
    expect(carriesEveryClass({ from: "app", to: "db" })).toBe(true);
    expect(carriesEveryClass({ from: "app", to: "db", classes: ["read", "write"] })).toBe(true);
    expect(carriesEveryClass({ from: "app", to: "db", classes: ["write", "read"] })).toBe(true);
  });

  it("is false for an edge limited to some classes", () => {
    expect(carriesEveryClass({ from: "app", to: "replica", classes: ["read"] })).toBe(false);
    expect(carriesEveryClass({ from: "app", to: "db", classes: ["write"] })).toBe(false);
  });

  it("agrees with insertOnLimitedEdgeError: a node may go on exactly the edges that carry every class", () => {
    expect(insertOnLimitedEdgeError({ from: "app", to: "db", classes: ["read", "write"] })).toBeUndefined();
    expect(insertOnLimitedEdgeError({ from: "app", to: "replica", classes: ["read"] })).toBeDefined();
  });
});
