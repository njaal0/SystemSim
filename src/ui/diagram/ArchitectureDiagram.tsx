// The architecture diagram: the scenario's nodes as boxes in columns, with
// arrows for the traffic between them. Plain SVG, laid out by layoutGraph.
//
// Each node shows its type, id, main capacity setting (e.g. "4 servers", or
// for a cache the share of requests it answered, see capacity.ts), health,
// load and arrivals, one per line. The line positions and box height come
// from the constants in layout.ts.
//
// Visual encoding (each one also spelled out in text, not only by colour):
// - Health: an up node has a solid border; a degraded node a dashed border;
//   a down node is greyed out with a dashed border. The status is written on
//   the node.
// - Load: a bar along the bottom fills its track with utilisation. Above 100% the bar
//   is full, the border is thick and the node says "overloaded". A node
//   with no capacity (down, or degraded to 0%) says "unavailable", in the
//   box and to screen readers, instead of showing the engine's utilisation 0.
// - Flow: an edge's stroke width grows with the rate it carries (first
//   attempts plus retries), and its label gives both in requests per second,
//   e.g. "1,000 rps + 565 retries", from the engine's per-edge metrics.
// - Request classes: an edge that carries only some classes (a read
//   replica's) is drawn in the accent colour, with an arrowhead to match, and
//   says so above its flow label, e.g. "reads only". It is not dashed,
//   because dashes mean degraded or down.

import { useId } from "react";

import type { EdgeMetrics, SimState, TickMetrics } from "../../engine";
import "./ArchitectureDiagram.css";
import { capacityText } from "./capacity.ts";
import { SMALLEST_SHOWN_RATE, formatRps } from "../format.ts";
import {
  edgeClassesLabel,
  formatPercent,
  formatRetries,
  hasNoCapacity,
  healthLabel,
  isOverloaded,
  shortId,
  typeLabel,
  type NodeHealth,
} from "./labels.ts";
import {
  ARROW_LENGTH,
  NODE_BAR_HEIGHT,
  NODE_BAR_INSET,
  NODE_FIRST_BASELINE,
  NODE_HEIGHT,
  NODE_LINE_HEIGHT,
  NODE_TEXT_INSET,
  NODE_WIDTH,
  layoutGraph,
} from "./layout.ts";

export interface ArchitectureDiagramProps {
  /** The current simulation state: supplies the nodes, edges, entry and (before any tick) each node's health. */
  readonly state: SimState;
  /**
   * Metrics of the tick to show, usually the latest one. Before the first
   * tick there are none: the diagram then shows only the structure and health.
   */
  readonly metrics?: TickMetrics | undefined;
}

/** How far below an edge's first-attempts label its retries label sits, so the two clear the line between them. */
const RETRIES_LABEL_OFFSET = 26;
/** How far above an edge's first-attempts label its "reads only" line sits: one line of 13 px text. */
const CLASSES_LABEL_OFFSET = 16;
/** The SVG is never drawn smaller than this share of its natural size, so 13 px text stays at 11 px or more. */
const MIN_SCALE = 0.85;
/**
 * Retries below this rate are not shown. The queueing maths gives a tiny
 * positive retry rate even on a healthy edge (e.g. 2e-78 rps, the far tail of
 * Erlang C), which is not a real event; formatRate would print it as "<0.1".
 * From this rate on it prints a number, so a shown retry label is always real.
 */
const MIN_SHOWN_RETRY_RPS = SMALLEST_SHOWN_RATE;

interface NodeView {
  readonly id: string;
  readonly type: string;
  readonly health: NodeHealth;
  /** E.g. "4 servers"; undefined for a type with no capacity setting shown (the load balancer). */
  readonly capacity: string | undefined;
  /** The capacity as a phrase for screen readers, e.g. "answers 73% of requests and is warm". */
  readonly capacityDescription: string | undefined;
  /** Undefined before the first tick. */
  readonly utilisation: number | undefined;
  readonly arrivalsRps: number | undefined;
}

export function ArchitectureDiagram({ state, metrics }: ArchitectureDiagramProps) {
  // Ids must be unique on the page, and useId's may contain characters that
  // are awkward in url(#...), so keep only letters and digits.
  const baseId = `diagram-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const titleId = `${baseId}-title`;
  const descId = `${baseId}-desc`;
  const arrowId = `${baseId}-arrow`;
  const partialArrowId = `${baseId}-arrow-partial`;

  // Not memoised: the engine returns new node and edge arrays every tick, so
  // a memo would miss every time, and within the engine's size caps the
  // layout is cheap.
  const layout = layoutGraph(state.nodes, state.edges, state.entry);

  const views = new Map<string, NodeView>(
    state.nodes.map((node) => {
      const nodeMetrics = metrics?.nodes[node.id];
      const capacity = capacityText(node, nodeMetrics);
      return [
        node.id,
        {
          id: node.id,
          type: node.type,
          health: nodeMetrics?.health ?? node.health,
          capacity: capacity?.label,
          capacityDescription: capacity?.description,
          utilisation: nodeMetrics?.utilisation,
          arrivalsRps: nodeMetrics?.arrivalsRps,
        },
      ];
    }),
  );

  // The engine's flow on each edge this tick, by "from->to". Undefined before the first tick.
  const edgeFlows = new Map<string, EdgeMetrics>((metrics?.edges ?? []).map((flow) => [edgeKey(flow), flow]));
  // "reads only" for an edge that carries only some request classes. The
  // classes are in the state's edges; the metrics do not carry them.
  const edgeClasses = new Map<string, string | undefined>(
    state.edges.map((edge) => [edgeKey(edge), edgeClassesLabel(edge.classes)]),
  );

  const description = [
    ...[...views.values()].map(describeNode),
    ...state.edges.map((edge) => {
      const flow = edgeFlows.get(edgeKey(edge));
      const carries = edgeClasses.get(edgeKey(edge));
      const sends = carries === undefined ? "sends" : `sends ${carries}`;
      return `${edge.from} ${sends} to ${edge.to}${flow === undefined ? "" : `, ${describeFlow(flow)}`}.`;
    }),
  ].join(" ");

  return (
    <div className="architecture-diagram">
      <svg
        role="img"
        aria-labelledby={titleId}
        aria-describedby={descId}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        width="100%"
        // Never shrink below MIN_SCALE of natural size, so the text stays
        // legible on a phone (the wrapper scrolls sideways instead), and never
        // grow past natural size, so a small graph in the wide desktop row is
        // not blown up.
        style={{
          minWidth: `${Math.round(layout.width * MIN_SCALE)}px`,
          maxWidth: `${layout.width}px`,
        }}
      >
        <title id={titleId}>Architecture diagram</title>
        <desc id={descId}>{description}</desc>
        <defs>
          {/* A fixed size in SVG units, not scaled by the stroke width, so a
              heavy edge's arrowhead does not cover labels or boxes. Its base
              sits at the path's end and its tip on the target's side. */}
          {[
            { id: arrowId, className: "architecture-diagram__arrowhead" },
            // For edges that carry only some classes, in their accent colour.
            { id: partialArrowId, className: "architecture-diagram__arrowhead architecture-diagram__arrowhead--partial" },
          ].map((arrow) => (
            <marker
              key={arrow.id}
              id={arrow.id}
              viewBox="0 0 10 10"
              refX="0"
              refY="5"
              markerUnits="userSpaceOnUse"
              markerWidth={ARROW_LENGTH}
              markerHeight={ARROW_LENGTH}
              orient="auto"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className={arrow.className} />
            </marker>
          ))}
        </defs>

        {layout.edges.map((edge) => {
          const flow = edgeFlows.get(edgeKey(edge));
          const retries = flow !== undefined && hasVisibleRetries(flow);
          const carries = edgeClasses.get(edgeKey(edge));
          const classes = ["diagram-edge"];
          if (edge.arcs) classes.push("diagram-edge--arc");
          if (carries !== undefined) classes.push("diagram-edge--partial");
          return (
            <g key={edgeKey(edge)} className={classes.join(" ")} data-from={edge.from} data-to={edge.to}>
              <path
                d={edge.path}
                fill="none"
                strokeWidth={edgeWidth(flow === undefined ? undefined : flow.firstAttemptRps + flow.retryRps)}
                markerEnd={`url(#${carries === undefined ? arrowId : partialArrowId})`}
              />
              {carries !== undefined && !(edge.arcs && flow !== undefined) && (
                // Above the flow label; on an arc with a flow, it leads the one-line label instead.
                <text
                  x={edge.labelX}
                  y={edge.arcs ? edge.labelY : edge.labelY - CLASSES_LABEL_OFFSET}
                  textAnchor="middle"
                  className="diagram-edge__label diagram-edge__classes"
                >
                  {carries}
                </text>
              )}
              {flow !== undefined &&
                (edge.arcs ? (
                  // Above an arc there is room for one line.
                  <text x={edge.labelX} y={edge.labelY} textAnchor="middle" className="diagram-edge__label">
                    {carries !== undefined && `${carries}: `}
                    {formatRps(flow.firstAttemptRps)}
                    {retries && ` + ${formatRetries(flow.retryRps)}`}
                  </text>
                ) : (
                  // Between two columns: first attempts above the line, retries below it.
                  <>
                    <text x={edge.labelX} y={edge.labelY} textAnchor="middle" className="diagram-edge__label">
                      {formatRps(flow.firstAttemptRps)}
                    </text>
                    {retries && (
                      <text
                        x={edge.labelX}
                        y={edge.labelY + RETRIES_LABEL_OFFSET}
                        textAnchor="middle"
                        className="diagram-edge__label diagram-edge__retries"
                      >
                        + {formatRetries(flow.retryRps)}
                      </text>
                    )}
                  </>
                ))}
            </g>
          );
        })}

        {layout.nodes.map((position) => {
          const view = views.get(position.id);
          if (view === undefined) return null;
          const noCapacity = hasNoCapacity(view.health);
          const overloaded = !noCapacity && view.utilisation !== undefined && isOverloaded(view.utilisation);
          const classes = ["diagram-node", `diagram-node--${view.health.status}`];
          if (overloaded) classes.push("diagram-node--overloaded");
          const barShare = Math.min(1, Math.max(0, view.utilisation ?? 0));
          const line = (n: number) => NODE_FIRST_BASELINE + n * NODE_LINE_HEIGHT;

          return (
            <g
              key={position.id}
              className={classes.join(" ")}
              data-node-id={position.id}
              transform={`translate(${position.x} ${position.y})`}
            >
              <title>{view.id}</title>
              <rect className="diagram-node__box" width={NODE_WIDTH} height={NODE_HEIGHT} rx={6} />
              <text x={NODE_TEXT_INSET} y={line(0)} className="diagram-node__type">
                {typeLabel(view.type)}
              </text>
              <text x={NODE_TEXT_INSET} y={line(1)} className="diagram-node__id">
                {shortId(view.id)}
              </text>
              {view.capacity !== undefined && (
                <text x={NODE_TEXT_INSET} y={line(2)} className="diagram-node__capacity">
                  {view.capacity}
                </text>
              )}
              <text x={NODE_TEXT_INSET} y={line(3)} className="diagram-node__health">
                {healthLabel(view.health)}
              </text>
              <text x={NODE_TEXT_INSET} y={line(4)} className="diagram-node__load">
                {view.utilisation === undefined
                  ? "load: –"
                  : noCapacity
                    ? "load: – (unavailable)"
                    : overloaded
                    ? `${formatPercent(view.utilisation)} overloaded`
                    : `${formatPercent(view.utilisation)} busy`}
              </text>
              <text x={NODE_TEXT_INSET} y={line(5)} className="diagram-node__arrivals">
                {view.arrivalsRps === undefined ? "in: –" : `in: ${formatRps(view.arrivalsRps)}`}
              </text>
              {!noCapacity && (
                // The bar's empty track, so the load reads as a meter.
                <rect
                  className="diagram-node__track"
                  x={NODE_BAR_INSET}
                  y={NODE_HEIGHT - NODE_BAR_HEIGHT - NODE_BAR_INSET}
                  width={NODE_WIDTH - 2 * NODE_BAR_INSET}
                  height={NODE_BAR_HEIGHT}
                />
              )}
              {view.utilisation !== undefined && !noCapacity && (
                <rect
                  className="diagram-node__bar"
                  x={NODE_BAR_INSET}
                  y={NODE_HEIGHT - NODE_BAR_HEIGHT - NODE_BAR_INSET}
                  width={(NODE_WIDTH - 2 * NODE_BAR_INSET) * barShare}
                  height={NODE_BAR_HEIGHT}
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** 1.5 units with no flow, up to 7 for heavy flow; logarithmic, as rates span orders of magnitude. */
function edgeWidth(flow: number | undefined): number {
  if (flow === undefined || !(flow > 0)) return 1.5;
  return Math.min(7, 1.5 + Math.log10(1 + flow));
}

function hasVisibleRetries(flow: EdgeMetrics): boolean {
  return flow.retryRps >= MIN_SHOWN_RETRY_RPS;
}

function edgeKey(edge: { readonly from: string; readonly to: string }): string {
  return `${edge.from}->${edge.to}`;
}

/** "1,000 rps" or "1,000 rps plus 565 retries", for screen readers. */
function describeFlow(flow: EdgeMetrics): string {
  const first = formatRps(flow.firstAttemptRps);
  return hasVisibleRetries(flow) ? `${first} plus ${formatRetries(flow.retryRps)}` : first;
}

/**
 * One sentence per node for screen readers, e.g.
 * "cache, Cache: down, answers 0% of requests and is cold, unavailable, 950 rps arriving."
 */
function describeNode(view: NodeView): string {
  const parts = [healthLabel(view.health)];
  if (view.capacityDescription !== undefined) parts.push(view.capacityDescription);
  if (view.utilisation !== undefined && hasNoCapacity(view.health)) {
    parts.push("unavailable");
  } else if (view.utilisation !== undefined) {
    parts.push(
      isOverloaded(view.utilisation)
        ? `overloaded at ${formatPercent(view.utilisation)}`
        : `${formatPercent(view.utilisation)} busy`,
    );
  }
  if (view.arrivalsRps !== undefined) parts.push(`${formatRps(view.arrivalsRps)} arriving`);
  return `${view.id}, ${typeLabel(view.type)}: ${parts.join(", ")}.`;
}
