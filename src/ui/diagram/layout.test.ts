import { describe, expect, it } from "vitest";

import {
  ARC_SPACE,
  COLUMN_GAP,
  NODE_CHAR_WIDTH_EM,
  NODE_FONT_SIZE,
  NODE_HEIGHT,
  NODE_TEXT_INSET,
  NODE_TEXT_MAX_CHARS,
  NODE_WIDTH,
  PADDING,
  layoutGraph,
  type GraphLayout,
  type LayoutEdgeInput,
  type PositionedNode,
} from "./layout.ts";
import { runScenario } from "../testRuns.ts";

const ids = (...names: string[]) => names.map((id) => ({ id }));

function columnOf(layout: GraphLayout, id: string): number {
  const node = layout.nodes.find((n) => n.id === id);
  if (node === undefined) throw new Error(`${id} not placed`);
  return node.column;
}

function expectEdgesRightwards(layout: GraphLayout, edges: readonly LayoutEdgeInput[]) {
  for (const edge of edges) {
    expect(columnOf(layout, edge.from), `${edge.from} -> ${edge.to}`).toBeLessThan(columnOf(layout, edge.to));
  }
  for (const edge of layout.edges) expect(edge.x2).toBeGreaterThan(edge.x1);
}

function placed(layout: GraphLayout, id: string): PositionedNode {
  const node = layout.nodes.find((n) => n.id === id);
  if (node === undefined) throw new Error(`${id} not placed`);
  return node;
}

/**
 * Points along an SVG path made of the commands layout.ts writes: M, L and
 * C (cubic Bézier), all absolute. Each segment is sampled 50 times.
 */
function samplePath(d: string): Array<{ x: number; y: number }> {
  const tokens = d.replaceAll(",", " ").trim().split(/\s+/);
  const points: Array<{ x: number; y: number }> = [];
  let at = { x: 0, y: 0 };
  let i = 0;
  const next = () => ({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
  while (i < tokens.length) {
    const command = tokens[i++];
    if (command === "M") {
      at = next();
      points.push(at);
    } else if (command === "L") {
      const end = next();
      for (let k = 1; k <= 50; k++) {
        const t = k / 50;
        points.push({ x: at.x + (end.x - at.x) * t, y: at.y + (end.y - at.y) * t });
      }
      at = end;
    } else if (command === "C") {
      const [c1, c2, end] = [next(), next(), next()];
      for (let k = 1; k <= 50; k++) {
        const t = k / 50;
        const u = 1 - t;
        const mix = (a: number, b: number, c: number, e: number) =>
          u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * e;
        points.push({ x: mix(at.x, c1.x, c2.x, end.x), y: mix(at.y, c1.y, c2.y, end.y) });
      }
      at = end;
    } else {
      throw new Error(`unexpected path command ${command}`);
    }
  }
  return points;
}

function expectDistinctPositions(layout: GraphLayout) {
  const spots = new Set(layout.nodes.map((node) => `${node.x},${node.y}`));
  expect(spots.size).toBe(layout.nodes.length);
}

describe("node size", () => {
  it("makes a node wide enough for its longest line, with the text inset on both sides", () => {
    const longestLine = NODE_TEXT_MAX_CHARS * NODE_CHAR_WIDTH_EM * NODE_FONT_SIZE;
    expect(NODE_WIDTH).toBeGreaterThanOrEqual(2 * NODE_TEXT_INSET + longestLine);
    expect(NODE_WIDTH - (2 * NODE_TEXT_INSET + longestLine)).toBeLessThan(1);
    // Pinned so a change to the width is deliberate: it sets the diagram's
    // minimum width, which App.css's desktop layout is planned around.
    expect(NODE_WIDTH).toBe(184);
  });
});

describe("layoutGraph", () => {
  // lb → app → cache → db, plus a shortcut app → db that skips a column.
  const nodes = ids("lb", "app", "cache", "db");
  const edges = [
    { from: "lb", to: "app" },
    { from: "app", to: "cache" },
    { from: "cache", to: "db" },
    { from: "app", to: "db" },
  ];

  it("puts the entry in the leftmost column", () => {
    const layout = layoutGraph(nodes, edges, "lb");

    expect(columnOf(layout, "lb")).toBe(0);
    expect(Math.min(...layout.nodes.map((n) => n.column))).toBe(0);
  });

  it("uses the longest path, so every edge points rightwards", () => {
    const layout = layoutGraph(nodes, edges, "lb");

    expect(columnOf(layout, "db")).toBe(3);
    expectEdgesRightwards(layout, edges);
  });

  it("gives every node a distinct position", () => {
    const fanOut = layoutGraph(ids("lb", "a", "b", "c", "db"), [
      { from: "lb", to: "a" },
      { from: "lb", to: "b" },
      { from: "lb", to: "c" },
      { from: "a", to: "db" },
    ], "lb");

    expectDistinctPositions(fanOut);
    expect(fanOut.nodes.filter((n) => n.column === 1).map((n) => n.row)).toEqual([0, 1, 2]);
  });

  it("places a node the entry cannot reach", () => {
    const layout = layoutGraph([...nodes, { id: "orphan" }], edges, "lb");

    expect(columnOf(layout, "orphan")).toBe(0);
    expectDistinctPositions(layout);
  });

  it("places a newly added node and leaves the others where they were", () => {
    const before = layoutGraph(nodes, edges, "lb");
    const after = layoutGraph([...nodes, { id: "replica" }], [...edges, { from: "app", to: "replica" }], "lb");

    expect(columnOf(after, "replica")).toBe(2);
    expectDistinctPositions(after);
    for (const node of before.nodes) {
      const moved = after.nodes.find((n) => n.id === node.id);
      expect(moved?.column).toBe(node.column);
      expect(moved?.row).toBe(node.row);
    }
  });

  it("arcs an edge that skips a column above the boxes it skips, and leaves room for it at the top", () => {
    const layout = layoutGraph(nodes, edges, "lb");
    const shortcut = layout.edges.find((e) => e.from === "app" && e.to === "db");
    if (shortcut === undefined) throw new Error("no app -> db edge");
    expect(shortcut.arcs).toBe(true);
    expect(layout.edges.filter((e) => e.arcs)).toHaveLength(1);

    // Every point of the path over the skipped box (cache) is above its top.
    const cache = placed(layout, "cache");
    const overCache = samplePath(shortcut.path).filter((p) => p.x >= cache.x && p.x <= cache.x + NODE_WIDTH);
    expect(overCache.length).toBeGreaterThan(10);
    for (const point of overCache) expect(point.y).toBeLessThan(cache.y);

    // The label is above the arc, inside the viewBox, and the boxes moved down to make room.
    expect(shortcut.labelY).toBeLessThan(Math.min(...overCache.map((p) => p.y)));
    expect(shortcut.labelY).toBeGreaterThan(PADDING);
    expect(Math.min(...layout.nodes.map((n) => n.y))).toBe(PADDING + ARC_SPACE);
    expect(layout.height).toBe(2 * PADDING + ARC_SPACE + NODE_HEIGHT);
  });

  it("keeps edges to the next column straight and adds no top room without an arc", () => {
    const layout = layoutGraph(ids("lb", "app"), [{ from: "lb", to: "app" }], "lb");

    expect(layout.edges[0]?.arcs).toBe(false);
    expect(layout.edges[0]?.path.startsWith("M ")).toBe(true);
    expect(Math.min(...layout.nodes.map((n) => n.y))).toBe(PADDING);
  });

  it("gives the same layout for the same graph", () => {
    expect(layoutGraph(nodes, edges, "lb")).toEqual(layoutGraph(nodes, edges, "lb"));
  });

  it("ends and places every node even if a cycle appears", () => {
    const layout = layoutGraph(ids("lb", "a", "b"), [
      { from: "lb", to: "a" },
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ], "lb");

    expect(layout.nodes).toHaveLength(3);
    expectDistinctPositions(layout);
  });

  it("skips edges to unknown nodes and sizes the viewBox to the content", () => {
    const layout = layoutGraph(ids("lb", "app"), [{ from: "lb", to: "app" }, { from: "app", to: "ghost" }], "lb");

    expect(layout.edges).toHaveLength(1);
    for (const node of layout.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeGreaterThanOrEqual(0);
    }
    const right = Math.max(...layout.nodes.map((n) => n.x));
    expect(layout.width).toBeGreaterThan(right);
  });

  it("sizes a four-column graph (Cold cache) at 1,088 units wide", () => {
    const layout = layoutGraph(nodes, edges, "lb");

    expect(layout.width).toBe(2 * PADDING + 4 * NODE_WIDTH + 3 * COLUMN_GAP);
    expect(layout.width).toBe(1088);
  });

  it("handles an empty graph", () => {
    const layout = layoutGraph([], [], "lb");

    expect(layout.nodes).toEqual([]);
    expect(layout.width).toBeGreaterThan(0);
  });

  it.each([
    ["cold-cache", ["lb", "app", "cache", "db"]],
    ["growing-pains", ["lb", "app", "db"]],
  ])("lays out the real %s graph as one row, left to right", (id, order) => {
    const { state } = runScenario(id);
    const layout = layoutGraph(state.nodes, state.edges, state.entry);

    expect(order.map((nodeId) => columnOf(layout, nodeId))).toEqual(order.map((_, i) => i));
    expect(new Set(layout.nodes.map((n) => n.y)).size).toBe(1);
    expectEdgesRightwards(layout, state.edges);
    expect(layout.edges).toHaveLength(state.edges.length);
  });

  it("moves the db a column right when addCache inserts a cache on app -> db (Growing pains)", () => {
    const before = runScenario("growing-pains");
    const after = runScenario("growing-pains", 1, [{ type: "choose", choiceId: "addCache" }]);
    const beforeLayout = layoutGraph(before.state.nodes, before.state.edges, before.state.entry);
    const afterLayout = layoutGraph(after.state.nodes, after.state.edges, after.state.entry);

    expect(after.state.appliedChoices).toEqual(["addCache"]);
    expect(after.state.nodes).toHaveLength(before.state.nodes.length + 1);
    expect(columnOf(afterLayout, "db")).toBe(columnOf(beforeLayout, "db") + 1);
    expect(afterLayout.edges.some((e) => e.arcs)).toBe(false);
    expectEdgesRightwards(afterLayout, after.state.edges);
    expect(afterLayout.edges).toHaveLength(after.state.edges.length);
  });

  it.each([
    ["growing-pains", "app"],
    ["cold-cache", "cache"],
  ])("puts a read replica in %s beside the database, below it, both fed straight from the %s", (id, upstream) => {
    const after = runScenario(id, 1, [{ type: "choose", choiceId: "addReadReplica" }]);
    const layout = layoutGraph(after.state.nodes, after.state.edges, after.state.entry);
    const replica = after.state.nodes.find((node) => node.type === "readReplica");
    if (replica === undefined) throw new Error("no replica added");

    expect(after.state.edges.find((edge) => edge.to === replica.id)).toMatchObject({ from: upstream, classes: ["read"] });
    expect(columnOf(layout, replica.id)).toBe(columnOf(layout, "db"));
    expect(columnOf(layout, upstream)).toBe(columnOf(layout, "db") - 1);
    expect(placed(layout, "db").row).toBe(0);
    expect(placed(layout, replica.id).row).toBe(1);
    expect(placed(layout, replica.id).y).toBeGreaterThanOrEqual(placed(layout, "db").y + NODE_HEIGHT);
    expectDistinctPositions(layout);
    expectEdgesRightwards(layout, after.state.edges);
    expect(layout.edges).toHaveLength(after.state.edges.length);
    expect(layout.edges.some((edge) => edge.arcs)).toBe(false);
    // The upstream node sits between its two targets, so the two edges fan
    // out up and down and their labels are on either side of it.
    const toDb = layout.edges.find((edge) => edge.from === upstream && edge.to === "db");
    const toReplica = layout.edges.find((edge) => edge.from === upstream && edge.to === replica.id);
    if (toDb === undefined || toReplica === undefined) throw new Error("edges not laid out");
    expect(toDb.y2).toBeLessThan(toDb.y1);
    expect(toReplica.y2).toBeGreaterThan(toReplica.y1);
    expect(toReplica.labelY - toDb.labelY).toBeGreaterThan(NODE_HEIGHT / 2);
  });
});
