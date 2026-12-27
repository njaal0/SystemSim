// Scenario format, version 1 (docs/design/engine-interfaces.md, section 1).
//
// Validation happens in two layers:
//   1. Shape: zod checks every field's type and range. Every object is
//      strict, so unknown (e.g. misspelled) keys are errors.
//   2. Graph: `checkGraph` (run through superRefine, only once the shape is
//      valid) checks the things that span several fields, such as edges
//      pointing at nodes that exist.

import { z } from "zod";

import {
  countRoutes,
  MAX_AVAILABLE_CHOICES,
  MAX_DURATION_TICKS,
  MAX_EDGES,
  MAX_INCIDENTS,
  MAX_NODES,
  MAX_OPERATIONS_PER_INCIDENT,
  MAX_REQUESTS_PER_USER_PER_SECOND,
  MAX_ROUTES,
  MAX_USERS,
  tooManyRoutes,
} from "./limits.ts";
import { classGapMessage, findClassGap, insertOnLimitedEdgeError } from "./edgeClasses.ts";
import { CURRENT_FORMAT_VERSION } from "./migrate.ts";
import { EdgeSpecSchema, IdSchema, NodeSpecSchema, OperationSchema, type EdgeSpec, type NodeSpec } from "./operation.ts";

/** Lowercase words joined by single hyphens, e.g. "growing-pains". */
const SlugSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be a slug such as \"growing-pains\"");

const NonNegativeInt = z.number().int().min(0);
const PositiveInt = z.number().int().positive();
const NonNegative = z.number().min(0);
/** A number of users, 0 to MAX_USERS (limits.ts), so the offered rate stays finite. */
const UserCount = NonNegative.max(MAX_USERS, `at most ${MAX_USERS} users`);

/**
 * The app being simulated. The engine only knows the request classes `read`
 * and `write`; the app gives them domain names, so a new app is just a new
 * scenario file.
 */
const AppSchema = z.strictObject({
  name: z.string().min(1),
  requestClasses: z.strictObject({
    read: z.string().min(1),
    write: z.string().min(1),
  }),
});

const TimelineSchema = z.strictObject({
  /**
   * Length of the run. Ticks are numbered 0 to durationTicks - 1. At most
   * MAX_DURATION_TICKS (limits.ts), so the UI's per-tick history stays bounded.
   */
  durationTicks: PositiveInt.max(MAX_DURATION_TICKS, `at most ${MAX_DURATION_TICKS} ticks`),
  /** Label shown when ticks stand for more real time, e.g. "about 6 months". */
  compressedTime: z.string().min(1).optional(),
});

// The array caps (limits.ts) keep memory bounded. zod checks .max before it
// parses the elements, so a huge or sparse array gives a single issue.
const ArchitectureSchema = z.strictObject({
  nodes: z.array(NodeSpecSchema).min(1, "must have at least one node").max(MAX_NODES, `at most ${MAX_NODES} nodes`),
  edges: z.array(EdgeSpecSchema).max(MAX_EDGES, `at most ${MAX_EDGES} edges`),
  /** Id of the node where user traffic enters, e.g. the load balancer. */
  entry: IdSchema,
});

/** How the number of users changes over the run. */
const UsersSchema = z.discriminatedUnion("pattern", [
  z.strictObject({ pattern: z.literal("steady"), users: UserCount }),
  z.strictObject({
    pattern: z.literal("dailyPeak"),
    base: UserCount,
    peak: UserCount,
    /** Length of one day in ticks; at least 1. */
    periodTicks: PositiveInt,
  }),
  z.strictObject({
    pattern: z.literal("spike"),
    base: UserCount,
    peak: UserCount,
    atTick: NonNegativeInt,
    durationTicks: PositiveInt,
  }),
  z.strictObject({ pattern: z.literal("growth"), from: UserCount, to: UserCount }),
]);

const LoadSchema = z.strictObject({
  users: UsersSchema,
  /** 0 to MAX_REQUESTS_PER_USER_PER_SECOND (limits.ts). */
  requestsPerUserPerSecond: NonNegative.max(
    MAX_REQUESTS_PER_USER_PER_SECOND,
    `at most ${MAX_REQUESTS_PER_USER_PER_SECOND} requests per user per second`,
  ),
  /** Share of requests that are reads; the rest are writes. */
  readRatio: z.number().min(0).max(1),
});

/** Operations scheduled to happen at a given tick. */
const IncidentSchema = z.strictObject({
  atTick: NonNegativeInt,
  label: z.string().min(1),
  operations: z.array(OperationSchema).max(MAX_OPERATIONS_PER_INCIDENT, `at most ${MAX_OPERATIONS_PER_INCIDENT} operations`),
});

const ScenarioShapeSchema = z.strictObject({
  formatVersion: z.literal(CURRENT_FORMAT_VERSION),
  id: SlugSchema,
  title: z.string().min(1),
  summary: z.string().min(1),
  app: AppSchema,
  timeline: TimelineSchema,
  architecture: ArchitectureSchema,
  load: LoadSchema,
  incidents: z.array(IncidentSchema).max(MAX_INCIDENTS, `at most ${MAX_INCIDENTS} incidents`),
  /** Ids of the choices the user may make, looked up in the choices registry. */
  availableChoices: z.array(IdSchema).max(MAX_AVAILABLE_CHOICES, `at most ${MAX_AVAILABLE_CHOICES} choices`),
});

type ScenarioShape = z.infer<typeof ScenarioShapeSchema>;

type Path = Array<string | number>;

/** A problem found by a graph check, with the path of the offending field. */
interface GraphIssue {
  path: Path;
  message: string;
}

/**
 * Cross-field checks on a scenario whose shape is already valid:
 *
 * - node ids are unique;
 * - edges refer to existing nodes, and no two edges have the same ends;
 * - the entry node exists and no edge points into it;
 * - the edges have no cycles (traffic must flow one way, from the entry
 *   point towards the data stores);
 * - every node with outgoing edges has at least one for each request class
 *   (edgeClasses.ts);
 * - the graph has at most MAX_ROUTES routes, as countRoutes counts them
 *   (each partial route from the entry and each retried variant; limits.ts);
 * - load-pattern parameters make sense together and with the timeline;
 * - incidents happen within the timeline (0 <= atTick < durationTicks);
 * - incident operations refer to nodes (and, for removeEdge and insertNode,
 *   an edge) that exist at that point, and keep the rules above (no cycles,
 *   no duplicate edges, entry node kept and never pointed into, every class
 *   routed, no node put on an edge that carries only some classes), and keep
 *   the graph within MAX_NODES, MAX_EDGES and MAX_ROUTES (limits.ts).
 */
function checkGraph(scenario: ScenarioShape): GraphIssue[] {
  const { nodes, edges } = scenario.architecture;
  const known = new Set(nodes.map((node) => node.id));
  const cycleIssues = checkNoCycles(edges, ["architecture", "edges"]);
  const classIssues = checkClassRoutes(edges, ["architecture", "edges"]);
  return [
    ...checkUniqueNodeIds(nodes),
    ...checkEdgeEndpoints(edges, known),
    ...checkUniqueEdges(edges, ["architecture", "edges"]),
    ...checkEntry(scenario.architecture, known),
    ...cycleIssues,
    ...classIssues,
    ...(cycleIssues.length === 0
      ? checkRoutes(
          nodes.map((node) => node.id),
          edges,
          scenario.architecture.entry,
          ["architecture", "edges"],
        )
      : []),
    ...checkLoad(scenario),
    ...checkIncidents(scenario, cycleIssues.length > 0, classIssues.length > 0),
  ];
}

function checkUniqueNodeIds(nodes: NodeSpec[]): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const seen = new Set<string>();
  nodes.forEach((node, i) => {
    if (seen.has(node.id)) {
      issues.push({ path: ["architecture", "nodes", i, "id"], message: `duplicate node id "${node.id}"` });
    }
    seen.add(node.id);
  });
  return issues;
}

function checkEdgeEndpoints(edges: EdgeSpec[], known: Set<string>): GraphIssue[] {
  const issues: GraphIssue[] = [];
  edges.forEach((edge, i) => {
    for (const end of ["from", "to"] as const) {
      if (!known.has(edge[end])) {
        issues.push({ path: ["architecture", "edges", i, end], message: `unknown node "${edge[end]}"` });
      }
    }
  });
  return issues;
}

/** The same `from -> to` twice is an error at the second one, e.g. `architecture.edges[3]`. */
function checkUniqueEdges(edges: readonly EdgeSpec[], path: Path): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const seen = new Set<string>();
  edges.forEach((edge, i) => {
    const key = JSON.stringify([edge.from, edge.to]);
    if (seen.has(key)) {
      issues.push({ path: [...path, i], message: duplicateEdge(edge) });
    }
    seen.add(key);
  });
  return issues;
}

function duplicateEdge(edge: EdgeSpec): string {
  return `duplicate edge from "${edge.from}" to "${edge.to}"`;
}

function checkEntry(architecture: ScenarioShape["architecture"], known: Set<string>): GraphIssue[] {
  const { entry, edges } = architecture;
  if (!known.has(entry)) {
    return [{ path: ["architecture", "entry"], message: `unknown node "${entry}"` }];
  }
  const issues: GraphIssue[] = [];
  edges.forEach((edge, i) => {
    if (edge.to === entry) {
      issues.push({ path: ["architecture", "edges", i, "to"], message: entryHasIncomingEdge(entry) });
    }
  });
  return issues;
}

function entryHasIncomingEdge(entry: string): string {
  return `the entry node "${entry}" may not have incoming edges`;
}

/**
 * Kahn's algorithm. Repeatedly remove a node that has no incoming edges,
 * together with its outgoing edges. In a graph without cycles this removes
 * every node (and the removal order is a topological sort). If nodes are left
 * over, each of them is on a cycle or downstream of one.
 *
 * Iterative, so a long chain of nodes cannot overflow the call stack.
 * Reports at most one issue, at `path`.
 */
function checkNoCycles(edges: readonly EdgeSpec[], path: Path): GraphIssue[] {
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const { from, to } of edges) {
    incoming.set(from, incoming.get(from) ?? 0);
    incoming.set(to, (incoming.get(to) ?? 0) + 1);
    const targets = outgoing.get(from) ?? [];
    targets.push(to);
    outgoing.set(from, targets);
  }

  const ready = [...incoming.keys()].filter((id) => incoming.get(id) === 0);
  for (let next = ready.pop(); next !== undefined; next = ready.pop()) {
    incoming.delete(next);
    for (const to of outgoing.get(next) ?? []) {
      const remaining = (incoming.get(to) ?? 0) - 1;
      incoming.set(to, remaining);
      if (remaining === 0) ready.push(to);
    }
  }

  if (incoming.size === 0) {
    return [];
  }
  const leftOver = [...incoming.keys()].map((id) => `"${id}"`).join(", ");
  return [{ path, message: `the edges form a cycle involving nodes ${leftOver}` }];
}

/** At most one issue, at `path`, if a node with outgoing edges has none for some request class. */
function checkClassRoutes(edges: readonly EdgeSpec[], path: Path): GraphIssue[] {
  const gap = findClassGap(edges);
  return gap === undefined ? [] : [{ path, message: classGapMessage(gap) }];
}

/** At most one issue, at `path`, if the graph has more than MAX_ROUTES routes (limits.ts). */
function checkRoutes(nodeIds: readonly string[], edges: readonly EdgeSpec[], entry: string, path: Path): GraphIssue[] {
  return countRoutes(nodeIds, edges, entry) <= MAX_ROUTES ? [] : [{ path, message: tooManyRoutes() }];
}

/** Checks that the load-pattern parameters make sense together and with the timeline. */
function checkLoad(scenario: ScenarioShape): GraphIssue[] {
  const users = scenario.load.users;
  const at: Path = ["load", "users"];
  const issues: GraphIssue[] = [];

  if (users.pattern === "spike" || users.pattern === "dailyPeak") {
    if (users.peak < users.base) {
      issues.push({ path: [...at, "peak"], message: `peak (${users.peak}) must be at least base (${users.base})` });
    }
  }
  // periodTicks >= 1 for dailyPeak is already enforced by the shape (PositiveInt).

  if (users.pattern === "spike") {
    const { durationTicks } = scenario.timeline;
    const lastTick = users.atTick + users.durationTicks - 1;
    if (lastTick > durationTicks - 1) {
      issues.push({
        path: [...at, "durationTicks"],
        message: `the spike (ticks ${users.atTick} to ${lastTick}) must lie within the timeline (0 to ${durationTicks - 1})`,
      });
    }
  }
  return issues;
}

/**
 * Replays the incident operations in time order (by atTick, then by their
 * order in the file), keeping track of which nodes and edges exist. So an
 * operation may refer to a node added by an earlier `addNode` and may not
 * refer to one removed by an earlier `removeNode`; likewise `removeEdge` and
 * `insertNode` need an edge that exists at that point (from the architecture
 * or an earlier `addNode`, `addEdge` or `insertNode`, and not already
 * removed).
 *
 * The user's choices are not known here, so incidents are checked against
 * the scenario as written. An incident that conflicts with an earlier choice
 * (say, removing app -> db after the user inserted a cache on it) is
 * rejected at run time instead (simulation/changes.ts).
 *
 * `cycleAlreadyReported` is true when the starting architecture already has
 * a cycle; then addNode does not report it again. Likewise
 * `classGapAlreadyReported` for a node that does not route some request
 * class. That rule is checked after each whole incident, not after each
 * operation, because an incident is applied all or nothing (as at run time,
 * simulation/operations.ts).
 *
 * Limits (limits.ts): the graph may not grow past MAX_NODES or MAX_EDGES at
 * any operation, nor past MAX_ROUTES after any incident (routes are only
 * counted while the graph has no cycle). The first limit broken ends the
 * replay, so a file full of addNodes costs no more than the limits allow.
 *
 * The same per-operation rules are checked at run time by
 * simulation/operations.ts. A new operation, or a new rule, must be added in
 * both places.
 */
function checkIncidents(
  scenario: ScenarioShape,
  cycleAlreadyReported: boolean,
  classGapAlreadyReported: boolean,
): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const { durationTicks } = scenario.timeline;
  const { entry } = scenario.architecture;

  scenario.incidents.forEach((incident, i) => {
    if (incident.atTick >= durationTicks) {
      issues.push({
        path: ["incidents", i, "atTick"],
        message: `tick ${incident.atTick} is outside the timeline (0 to ${durationTicks - 1})`,
      });
    }
  });

  // Array.prototype.sort is stable, so incidents on the same tick keep their
  // order from the file.
  const known = new Set(scenario.architecture.nodes.map((node) => node.id));
  let edges: EdgeSpec[] = [...scenario.architecture.edges];
  let cycleReported = cycleAlreadyReported;
  let classGapReported = classGapAlreadyReported;
  const inTimeOrder = scenario.incidents
    .map((incident, index) => ({ incident, index }))
    .sort((a, b) => a.incident.atTick - b.incident.atTick);

  let overLimit = false;
  const checkSize = (at: Path): void => {
    if (known.size > MAX_NODES) {
      issues.push({ path: at, message: `the graph would have more than ${MAX_NODES} nodes at this point` });
      overLimit = true;
    } else if (edges.length > MAX_EDGES) {
      issues.push({ path: at, message: `the graph would have more than ${MAX_EDGES} edges at this point` });
      overLimit = true;
    }
  };

  for (const { incident, index } of inTimeOrder) {
    if (overLimit) break;
    for (const [j, operation] of incident.operations.entries()) {
      if (overLimit) break;
      const at: Path = ["incidents", index, "operations", j];
      const unknown = (id: string, ...field: Path): void => {
        if (!known.has(id)) issues.push({ path: [...at, ...field], message: `unknown node "${id}"` });
      };

      switch (operation.op) {
        case "setConfig":
        case "setHealth":
          unknown(operation.node, "node");
          break;

        case "removeNode": {
          const removed = operation.node;
          unknown(removed, "node");
          if (removed === entry) {
            issues.push({ path: [...at, "node"], message: `cannot remove the entry node "${entry}"` });
          }
          known.delete(removed);
          edges = edges.filter((edge) => edge.from !== removed && edge.to !== removed);
          break;
        }

        case "removeEdge": {
          const { from, to } = operation;
          unknown(from, "from");
          unknown(to, "to");
          if (known.has(from) && known.has(to) && !edges.some((edge) => edge.from === from && edge.to === to)) {
            issues.push({ path: at, message: `there is no edge from "${from}" to "${to}" at this point` });
          }
          edges = edges.filter((edge) => edge.from !== from || edge.to !== to);
          break;
        }

        case "addNode": {
          const added = operation.node.id;
          if (known.has(added)) {
            issues.push({ path: [...at, "node", "id"], message: `duplicate node id "${added}"` });
          }
          known.add(added);
          operation.edges.forEach((edge, k) => {
            unknown(edge.from, "edges", k, "from");
            unknown(edge.to, "edges", k, "to");
            if (edge.from !== added && edge.to !== added) {
              issues.push({ path: [...at, "edges", k], message: `edge must start or end at the new node "${added}"` });
            }
            if (edge.to === entry) {
              issues.push({ path: [...at, "edges", k, "to"], message: entryHasIncomingEdge(entry) });
            }
          });
          issues.push(...checkUniqueEdges(operation.edges, [...at, "edges"]));
          edges = [...edges, ...operation.edges];
          checkSize(at);
          if (!cycleReported) {
            const cycleIssues = checkNoCycles(edges, [...at, "edges"]);
            issues.push(...cycleIssues);
            cycleReported = cycleIssues.length > 0;
          }
          break;
        }

        case "insertNode": {
          const { from, to } = operation;
          const added = operation.node.id;
          unknown(from, "from");
          unknown(to, "to");
          const onEdge = (edge: EdgeSpec): boolean => edge.from === from && edge.to === to;
          if (known.has(from) && known.has(to) && !edges.some(onEdge)) {
            issues.push({ path: at, message: `there is no edge from "${from}" to "${to}" at this point` });
          }
          if (known.has(added)) {
            issues.push({ path: [...at, "node", "id"], message: `duplicate node id "${added}"` });
          }
          const old = edges.find(onEdge);
          const limited = old === undefined ? undefined : insertOnLimitedEdgeError(old);
          if (limited !== undefined) {
            // Rejected, so the node is not added and the edges stay as they
            // were (and no class gap is reported on top of this).
            issues.push({ path: at, message: limited });
          } else {
            known.add(added);
            edges = edges.flatMap((edge) =>
              onEdge(edge) ? [{ from, to: added, retries: 0 }, { from: added, to, retries: edge.retries }] : [edge],
            );
          }
          checkSize(at);
          // Cannot happen with a fresh id on an existing edge of an acyclic
          // graph, but checked so the rule holds whatever the input.
          if (!cycleReported) {
            const cycleIssues = checkNoCycles(edges, at);
            issues.push(...cycleIssues);
            cycleReported = cycleIssues.length > 0;
          }
          break;
        }

        case "addEdge": {
          const { from, to } = operation;
          unknown(from, "from");
          unknown(to, "to");
          if (to === entry) {
            issues.push({ path: [...at, "to"], message: entryHasIncomingEdge(entry) });
          }
          const added: EdgeSpec = { from, to, retries: operation.retries, classes: operation.classes };
          if (edges.some((edge) => edge.from === from && edge.to === to)) {
            issues.push({ path: at, message: duplicateEdge(added) });
          }
          edges = [...edges, added];
          checkSize(at);
          if (!cycleReported) {
            const cycleIssues = checkNoCycles(edges, at);
            issues.push(...cycleIssues);
            cycleReported = cycleIssues.length > 0;
          }
          break;
        }
      }
    }
    if (!overLimit && !classGapReported) {
      const classIssues = checkClassRoutes(edges, ["incidents", index]);
      issues.push(...classIssues);
      classGapReported = classIssues.length > 0;
    }
    if (!overLimit && !cycleReported) {
      const routeIssues = checkRoutes([...known], edges, entry, ["incidents", index]);
      issues.push(...routeIssues);
      overLimit = routeIssues.length > 0;
    }
  }
  return issues;
}

/** The full version 1 schema: shape plus graph checks. */
export const ScenarioSchema = ScenarioShapeSchema.superRefine((scenario, ctx) => {
  for (const issue of checkGraph(scenario)) {
    ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  }
});

export type Scenario = z.infer<typeof ScenarioSchema>;
export type ScenarioApp = Scenario["app"];
export type Timeline = Scenario["timeline"];
export type Architecture = Scenario["architecture"];
export type Load = Scenario["load"];
export type UserPattern = Load["users"];
export type Incident = Scenario["incidents"][number];
