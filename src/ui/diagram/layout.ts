// Where each node of the architecture diagram goes. Pure and deterministic:
// the same graph always gives the same layout, and no React or DOM is needed.
//
// Columns are the longest-path depth from the sources (the entry is always a
// source), so every edge points rightwards even when a path skips a column.
// Rows follow the scenario's node order within each column, so adding a node
// keeps the others' columns and rows: a new node lands at the bottom of its
// column. Positions can still shift, though: shorter columns are centred
// against the tallest, so the other nodes in the new node's column move up,
// and every column moves if the new node makes the tallest column taller.
//
// An edge to the next column is a straight line. An edge that skips a column
// would cross the boxes in between, so it arcs above the whole row instead,
// and the layout leaves room for it at the top.

/**
 * The text inside a node box, in SVG units (shared with ArchitectureDiagram,
 * which draws line n at baseline NODE_FIRST_BASELINE + n × NODE_LINE_HEIGHT).
 * Type, id, capacity, health, load and arrivals: one line each.
 */
export const NODE_LINE_COUNT = 6;
export const NODE_LINE_HEIGHT = 17;
export const NODE_FIRST_BASELINE = 22;
/** Room below the last baseline for descenders (13 px text) before the gap above the load bar. */
export const NODE_TEXT_DESCENT = 4;
/** Gap between the text and the load bar. */
export const NODE_BAR_GAP = 3;
/** Height of the load bar along the bottom, and its inset from the box's edges. */
export const NODE_BAR_HEIGHT = 6;
export const NODE_BAR_INSET = 1;

/** Size of the node text, in SVG units (ArchitectureDiagram.css sets it to 13 px). */
export const NODE_FONT_SIZE = 13;
/** Where each line of node text starts, from the box's left edge; the same room is kept on the right. */
export const NODE_TEXT_INSET = 10;
/**
 * The longest line of node text, in characters: the capacity line's limit
 * (capacity.ts and its tests), e.g. "answers 99%, 99% warm". The other lines
 * are no longer: "load: – (unavailable)" is also 21, "degraded (99% speed)"
 * 20, and ids are cut at 16 (labels.ts).
 */
export const NODE_TEXT_MAX_CHARS = 21;
/**
 * The average width of a character of node text, in ems, chosen with room
 * for wide fonts. The text uses the system font, so its width depends on the
 * visitor's machine. Measured in Chromium at 13 px, "answers 99%, 99% warm"
 * is 154 units in macOS's system-ui (0.56 em a character) and 147 in Arial
 * (0.54 em). DejaVu Sans, the usual system font on Linux (and so in CI), is
 * wider: about 165 units by its glyph widths (0.60 em).
 */
export const NODE_CHAR_WIDTH_EM = 0.6;

/**
 * Size of a node box, in SVG units: its lines of text, then the load bar.
 *
 * The width is derived from the longest line, so it changes with the label
 * limit instead of being tuned by hand: the inset on both sides plus 21
 * characters at 0.6 em, rounded up (184 units). The box used to be 160
 * units, and "answers 40%, 56% warm" ran 3 to 4 units past its right edge.
 * A smaller left inset would also have stopped that, but only by putting
 * the text against the right border, and a wider font would still overflow.
 */
export const NODE_WIDTH = Math.ceil(2 * NODE_TEXT_INSET + NODE_TEXT_MAX_CHARS * NODE_CHAR_WIDTH_EM * NODE_FONT_SIZE);
export const NODE_HEIGHT =
  NODE_FIRST_BASELINE +
  (NODE_LINE_COUNT - 1) * NODE_LINE_HEIGHT +
  NODE_TEXT_DESCENT +
  NODE_BAR_GAP +
  NODE_BAR_HEIGHT +
  NODE_BAR_INSET;
/** Room between columns, wide enough for an edge's flow labels ("+ 9,999 retries"). */
export const COLUMN_GAP = 112;
export const ROW_GAP = 24;
/** Space around the content, inside the viewBox. */
export const PADDING = 8;
/** Extra room at the top, only when an edge arcs over a column: the arc and its one-line label. */
export const ARC_SPACE = 32;
/** How far above the top of the boxes an arc runs. */
export const ARC_CLEARANCE = 10;
/** Length of an arrowhead. Paths stop this far short of the target, and the arrowhead fills the gap. */
export const ARROW_LENGTH = 10;

export interface LayoutNodeInput {
  readonly id: string;
}

export interface LayoutEdgeInput {
  readonly from: string;
  readonly to: string;
}

export interface PositionedNode {
  readonly id: string;
  /** 0 is the leftmost column. */
  readonly column: number;
  /** 0 is the top row of the node's column. */
  readonly row: number;
  /** Top-left corner of the node box. */
  readonly x: number;
  readonly y: number;
}

export interface PositionedEdge {
  readonly from: string;
  readonly to: string;
  /** From the middle of the source's right side... */
  readonly x1: number;
  readonly y1: number;
  /** ...to the middle of the target's left side, where the arrowhead's tip goes. */
  readonly x2: number;
  readonly y2: number;
  /** True when the edge skips at least one column and so arcs above the row. */
  readonly arcs: boolean;
  /** SVG path data, ending ARROW_LENGTH short of (x2, y2). */
  readonly path: string;
  /**
   * Where the flow label goes (its centre and baseline): just above the
   * middle of a straight edge, or above the top of an arc.
   */
  readonly labelX: number;
  readonly labelY: number;
}

export interface GraphLayout {
  /** In the same order as the input nodes. */
  readonly nodes: readonly PositionedNode[];
  /** In the same order as the input edges; edges to unknown nodes are left out. */
  readonly edges: readonly PositionedEdge[];
  /** Size of the content, for the SVG viewBox ("0 0 width height"). */
  readonly width: number;
  readonly height: number;
}

/**
 * Lays out the graph in columns from left to right.
 *
 * - The entry is in column 0. Edges into the entry are ignored when computing
 *   depths (the engine never creates them), so it stays leftmost.
 * - A node the entry cannot reach is still placed, at its own depth from
 *   whichever source does reach it (column 0 if nothing does).
 * - The engine rejects cycles at load. If one appears anyway, its nodes are
 *   placed one column right of their deepest placed predecessor instead of
 *   looping forever.
 */
export function layoutGraph(
  nodes: readonly LayoutNodeInput[],
  edges: readonly LayoutEdgeInput[],
  entry: string,
): GraphLayout {
  const ids = new Set(nodes.map((node) => node.id));
  const usable = edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to) && edge.to !== entry);
  const columns = longestPathDepths(nodes, usable);

  // Rows: count down each column in node order.
  const rowsUsed = new Map<number, number>();
  const rows = new Map<string, number>();
  for (const node of nodes) {
    const column = columns.get(node.id) ?? 0;
    const row = rowsUsed.get(column) ?? 0;
    rows.set(node.id, row);
    rowsUsed.set(column, row + 1);
  }

  const columnCount = nodes.length === 0 ? 0 : Math.max(...columns.values()) + 1;
  const tallest = Math.max(0, ...rowsUsed.values());
  const column = (id: string): number => columns.get(id) ?? 0;
  const anyArcs = edges.some((edge) => ids.has(edge.from) && ids.has(edge.to) && column(edge.to) - column(edge.from) > 1);
  // The top of the boxes: lower when an arc needs room above them.
  const top = PADDING + (anyArcs ? ARC_SPACE : 0);

  const positioned: PositionedNode[] = nodes.map((node) => {
    const nodeColumn = column(node.id);
    const row = rows.get(node.id) ?? 0;
    // Centre shorter columns against the tallest one.
    const offset = (tallest - (rowsUsed.get(nodeColumn) ?? 0)) / 2;
    return {
      id: node.id,
      column: nodeColumn,
      row,
      x: PADDING + nodeColumn * (NODE_WIDTH + COLUMN_GAP),
      y: top + (row + offset) * (NODE_HEIGHT + ROW_GAP),
    };
  });

  const byId = new Map(positioned.map((node) => [node.id, node]));
  const positionedEdges: PositionedEdge[] = [];
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const x1 = from.x + NODE_WIDTH;
    const y1 = from.y + NODE_HEIGHT / 2;
    const x2 = to.x;
    const y2 = to.y + NODE_HEIGHT / 2;
    const ends = { from: edge.from, to: edge.to, x1, y1, x2, y2 };
    positionedEdges.push(to.column - from.column > 1 ? arcEdge(ends, top - ARC_CLEARANCE) : straightEdge(ends));
  }

  return {
    nodes: positioned,
    edges: positionedEdges,
    width: columnCount === 0 ? 2 * PADDING : 2 * PADDING + columnCount * NODE_WIDTH + (columnCount - 1) * COLUMN_GAP,
    height: tallest === 0 ? 2 * PADDING : top + PADDING + tallest * NODE_HEIGHT + (tallest - 1) * ROW_GAP,
  };
}

type EdgeEnds = Pick<PositionedEdge, "from" | "to" | "x1" | "y1" | "x2" | "y2">;

/** A straight line, stopped short of the target so the arrowhead's tip lands on it. */
function straightEdge(ends: EdgeEnds): PositionedEdge {
  const { x1, y1, x2, y2 } = ends;
  const length = Math.hypot(x2 - x1, y2 - y1);
  const back = length > 0 ? ARROW_LENGTH / length : 0;
  const endX = x2 - (x2 - x1) * back;
  const endY = y2 - (y2 - y1) * back;
  return {
    ...ends,
    arcs: false,
    path: `M ${x1} ${y1} L ${endX} ${endY}`,
    labelX: (x1 + x2) / 2,
    labelY: (y1 + y2) / 2 - 8,
  };
}

/**
 * An edge that skips columns: it curves up within the first gap, runs flat at
 * `arcY` over the boxes it skips, and curves down within the last gap. The
 * curves stay inside the gaps, where there are no boxes.
 */
function arcEdge(ends: EdgeEnds, arcY: number): PositionedEdge {
  const { x1, y1, x2, y2 } = ends;
  const half = COLUMN_GAP / 2;
  const path = [
    `M ${x1} ${y1}`,
    `C ${x1 + half} ${y1}, ${x1 + half} ${arcY}, ${x1 + COLUMN_GAP} ${arcY}`,
    `L ${x2 - COLUMN_GAP} ${arcY}`,
    `C ${x2 - half} ${arcY}, ${x2 - half} ${y2}, ${x2 - ARROW_LENGTH} ${y2}`,
  ].join(" ");
  return { ...ends, arcs: true, path, labelX: (x1 + x2) / 2, labelY: arcY - 5 };
}

/**
 * Depth of each node: 0 for a node with no incoming edges, otherwise one more
 * than its deepest predecessor. Visits nodes in topological order (Kahn's
 * algorithm), which handles each edge once, so it always ends.
 */
function longestPathDepths(
  nodes: readonly LayoutNodeInput[],
  edges: readonly LayoutEdgeInput[],
): Map<string, number> {
  const incoming = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  for (const edge of edges) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);

  const depth = new Map<string, number>();
  const queue = nodes.filter((node) => incoming.get(node.id) === 0).map((node) => node.id);
  for (const id of queue) depth.set(id, 0);

  // `queue` grows while we walk it (a for-of over an array sees pushed
  // items); each node enters it at most once.
  for (const id of queue) {
    const here = depth.get(id) ?? 0;
    for (const edge of edges) {
      if (edge.from !== id) continue;
      depth.set(edge.to, Math.max(depth.get(edge.to) ?? 0, here + 1));
      const left = (incoming.get(edge.to) ?? 0) - 1;
      incoming.set(edge.to, left);
      if (left === 0) queue.push(edge.to);
    }
  }

  // Nodes on (or behind) a cycle never reach zero incoming edges. They keep
  // the depth their placed predecessors gave them, or 0.
  for (const node of nodes) {
    if (!depth.has(node.id)) depth.set(node.id, 0);
  }
  return depth;
}
