// Scenario format, version 1 (docs/design/engine-interfaces.md, section 1).
//
// Validation happens in two layers:
//   1. Shape: zod checks every field's type and range. Every object is
//      strict, so unknown (e.g. misspelled) keys are errors.
//   2. Graph: `checkGraph` (run through superRefine, only once the shape is
//      valid) checks the things that span several fields, such as edges
//      pointing at nodes that exist.
// What needs the component types or the simulation (node configs, and what
// the incidents do) is checked by createSimulation (simulation/create.ts).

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
import { classGapMessage, findClassGap } from "./edgeClasses.ts";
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

/** Where problems with the edges as a whole are reported. */
const EDGES: Path = ["architecture", "edges"];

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
 * - incidents happen within the timeline (0 <= atTick < durationTicks).
 */
function checkGraph(scenario: ScenarioShape): GraphIssue[] {
  const { nodes, edges } = scenario.architecture;
  const known = new Set(nodes.map((node) => node.id));
  const cycleIssues = checkNoCycles(edges);
  return [
    ...checkUniqueNodeIds(nodes),
    ...checkEdgeEndpoints(edges, known),
    ...checkUniqueEdges(edges),
    ...checkEntry(scenario.architecture, known),
    ...cycleIssues,
    ...checkClassRoutes(edges),
    // Routes can only be counted when there is no cycle.
    ...(cycleIssues.length === 0 ? checkRoutes(scenario.architecture) : []),
    ...checkLoad(scenario),
    ...checkIncidentTicks(scenario),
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
function checkUniqueEdges(edges: readonly EdgeSpec[]): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const seen = new Set<string>();
  edges.forEach((edge, i) => {
    const key = JSON.stringify([edge.from, edge.to]);
    if (seen.has(key)) {
      issues.push({
        path: ["architecture", "edges", i],
        message: `duplicate edge from "${edge.from}" to "${edge.to}"`,
      });
    }
    seen.add(key);
  });
  return issues;
}

function checkEntry(architecture: ScenarioShape["architecture"], known: Set<string>): GraphIssue[] {
  const { entry, edges } = architecture;
  if (!known.has(entry)) {
    return [{ path: ["architecture", "entry"], message: `unknown node "${entry}"` }];
  }
  const issues: GraphIssue[] = [];
  edges.forEach((edge, i) => {
    if (edge.to === entry) {
      issues.push({ path: ["architecture", "edges", i, "to"], message: `the entry node "${entry}" may not have incoming edges` });
    }
  });
  return issues;
}

/**
 * Kahn's algorithm. Repeatedly remove a node that has no incoming edges,
 * together with its outgoing edges. In a graph without cycles this removes
 * every node (and the removal order is a topological sort). If nodes are left
 * over, each of them is on a cycle or downstream of one.
 *
 * Iterative, so a long chain of nodes cannot overflow the call stack.
 * Reports at most one issue.
 */
function checkNoCycles(edges: readonly EdgeSpec[]): GraphIssue[] {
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
  return [{ path: EDGES, message: `the edges form a cycle involving nodes ${leftOver}` }];
}

/** At most one issue, if a node with outgoing edges has none for some request class. */
function checkClassRoutes(edges: readonly EdgeSpec[]): GraphIssue[] {
  const gap = findClassGap(edges);
  return gap === undefined ? [] : [{ path: EDGES, message: classGapMessage(gap) }];
}

/** At most one issue, if the graph has more than MAX_ROUTES routes (limits.ts). */
function checkRoutes({ nodes, edges, entry }: ScenarioShape["architecture"]): GraphIssue[] {
  const routes = countRoutes(
    nodes.map((node) => node.id),
    edges,
    entry,
  );
  return routes <= MAX_ROUTES ? [] : [{ path: EDGES, message: tooManyRoutes() }];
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
 * Incidents must happen within the timeline. What their operations do is
 * checked by createSimulation, which replays them (simulation/create.ts).
 */
function checkIncidentTicks(scenario: ScenarioShape): GraphIssue[] {
  const { durationTicks } = scenario.timeline;
  return scenario.incidents.flatMap(({ atTick }, i) =>
    atTick < durationTicks
      ? []
      : [{ path: ["incidents", i, "atTick"], message: `tick ${atTick} is outside the timeline (0 to ${durationTicks - 1})` }],
  );
}

/** The full version 1 schema: shape plus graph checks. */
export const ScenarioSchema = ScenarioShapeSchema.superRefine((scenario, ctx) => {
  for (const issue of checkGraph(scenario)) {
    ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  }
});

export type Scenario = z.infer<typeof ScenarioSchema>;
export type ScenarioApp = Scenario["app"];
export type Load = Scenario["load"];
export type UserPattern = Load["users"];
export type Incident = Scenario["incidents"][number];
