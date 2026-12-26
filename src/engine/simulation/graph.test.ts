import { describe, expect, it } from "vitest";

import { tickGraph, topologicalOrder } from "./graph.ts";

describe("topologicalOrder", () => {
  it("orders a chain from the entry downwards, whatever the declaration order", () => {
    const edges = [
      { from: "lb", to: "app" },
      { from: "app", to: "db" },
    ];
    expect(topologicalOrder(["db", "app", "lb"], edges)).toEqual(["lb", "app", "db"]);
  });

  it("keeps the declaration order when there are no edges", () => {
    expect(topologicalOrder(["c", "a", "b"], [])).toEqual(["c", "a", "b"]);
  });

  it("breaks ties by declaration order", () => {
    // b and a are both ready at the start; b is declared first.
    const edges = [
      { from: "a", to: "c" },
      { from: "b", to: "c" },
    ];
    expect(topologicalOrder(["b", "a", "c"], edges)).toEqual(["b", "a", "c"]);
    expect(topologicalOrder(["a", "b", "c"], edges)).toEqual(["a", "b", "c"]);
  });

  it("picks the earliest-declared ready node at every step, not only at the start", () => {
    // After a, both b and d are ready; b is declared before d, and so is c.
    const edges = [
      { from: "a", to: "d" },
      { from: "b", to: "c" },
    ];
    expect(topologicalOrder(["a", "b", "c", "d"], edges)).toEqual(["a", "b", "c", "d"]);
  });

  it("waits for every upstream node in a diamond", () => {
    const edges = [
      { from: "lb", to: "app" },
      { from: "lb", to: "cache" },
      { from: "app", to: "db" },
      { from: "cache", to: "db" },
    ];
    expect(topologicalOrder(["db", "cache", "app", "lb"], edges)).toEqual(["lb", "cache", "app", "db"]);
  });

  it("throws on a cycle (a loaded scenario never has one)", () => {
    const edges = [
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ];
    expect(() => topologicalOrder(["a", "b"], edges)).toThrow(/cycle/);
  });
});

describe("tickGraph", () => {
  const edges = [
    { from: "lb", to: "app" },
    { from: "lb", to: "cache" },
    { from: "app", to: "db" },
    { from: "cache", to: "db" },
  ];

  it("gives the order and, for each node, its index and its edges in edge-list order", () => {
    const graph = tickGraph(["db", "cache", "app", "lb"], edges);
    expect(graph.order).toEqual(["lb", "cache", "app", "db"]);
    expect(graph.indexById.get("lb")).toBe(3);
    expect(graph.outEdges.get("lb")?.map((ref) => ref.index)).toEqual([0, 1]);
    expect(graph.inEdges.get("db")?.map((ref) => ref.edge.from)).toEqual(["app", "cache"]);
    expect(graph.inEdges.get("lb")).toEqual([]);
    expect(graph.outEdges.get("db")).toEqual([]);
  });

  it("rejects an edge whose end does not exist", () => {
    expect(() => tickGraph(["a"], [{ from: "a", to: "b" }])).toThrow(
      "corrupt simulation state: edge a -> b names a node that does not exist",
    );
  });

  it("rejects a cycle", () => {
    const cycle = [
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ];
    expect(() => tickGraph(["a", "b"], cycle)).toThrow("corrupt simulation state: the edges form a cycle");
  });

  it("rejects duplicate node ids", () => {
    expect(() => tickGraph(["a", "a"], [])).toThrow('corrupt simulation state: two nodes have the id "a"');
  });
});
