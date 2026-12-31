# Engine interfaces: scenario format, component contract, message API

- **Status:** Accepted; describes the engine as built in step 1, and is kept in step with the code
- **Date:** 2026-12-26

The code below shows the shape of each interface; the source in `src/engine/` is the final word. The decisions behind it are in ADRs 0001–0004.

## Decisions from the owner (2026-12-26)

| Question | Answer |
|---|---|
| Who writes the engine core | Agents write it. Njål reviews it and has to be able to explain it. |
| Stack | As proposed: strict TypeScript, React, Vite, SVG, uPlot, static site |
| Simulated app | The format must support several apps. The first scenarios use an **online shop**. |
| UI language | English |
| Hosting | A subdomain of Njål's website |

**Supporting several apps.** The engine only knows two request classes, `read` and `write`. A scenario's `app` block gives them domain names, such as "Browse products" and "Place order", and sets the read/write mix. A new app, for example a patient booking system, is therefore just a new scenario file and needs no engine change.

## 1. Scenario format (version 1)

Scenarios are JSON files in `src/scenarios/`. The engine checks them against a zod schema when they are loaded.

```jsonc
{
  "formatVersion": 1,
  "id": "growing-pains",
  "title": "Growing pains",
  "summary": "Your shop grows from 1,000 to 20,000 users. Something will give.",
  "app": {
    "name": "Online shop",
    "requestClasses": { "read": "Browse products", "write": "Place order" }
  },
  "timeline": { "durationTicks": 600, "compressedTime": "about 6 months" },
  "architecture": {
    "nodes": [
      { "id": "lb",  "type": "loadBalancer", "config": {} },
      { "id": "app", "type": "appServer",    "config": { "servers": 2, "serviceTimeMs": { "read": 20, "write": 40 }, "timeoutMs": 2000 } },
      { "id": "db",  "type": "database",     "config": { "cores": 4, "serviceTimeMs": { "read": 8, "write": 15 } } }
    ],
    "edges": [
      { "from": "lb", "to": "app" },
      { "from": "app", "to": "db", "retries": 2 }   // optional, 0 to 5, default 0: extra attempts when db fails
      // optional "classes": ["read"] limits an edge to some request classes (non-empty, no repeats);
      // missing means every class
    ],
    "entry": "lb"                 // where user traffic enters; no edge may point into it
  },
  "load": {
    "users": { "pattern": "growth", "from": 1000, "to": 20000 },
    "requestsPerUserPerSecond": 0.05,
    "readRatio": 0.9
  },
  "incidents": [
    // e.g. { "atTick": 300, "label": "Database disk slows down",
    //        "operations": [{ "op": "setHealth", "node": "db", "health": "degraded", "factor": 0.5 }] }
  ],
  "availableChoices": ["addAppServer", "addDatabaseIndex", "addCache", "upgradeDatabase"]
}
```

- **Routing by class.** A node splits each request class equally over its outgoing edges that carry that class. An edge without `classes` carries both. So with `app→db` and `app→replica` (`"classes": ["read"]`), half the reads go to each and every write goes to the database. Every node with outgoing edges must have at least one for each class; the schema rejects anything else at load, a change (incident or choice) that would leave such a gap is rejected, and `step` refuses a revived state with one (before the tick's changes, so a change that would close the gap does not rescue it). Putting a node on an edge that carries only some classes (`insertNode` on `app→replica`) is rejected, at load and at run time, because the new node would have no edge for the other class: `cannot put a node on edge app -> replica: it carries only read requests, so the new node would have no edge for write requests`. `classes` is optional, so the format stays at version 1 (`engine/scenario/edgeClasses.ts`).
- **Load patterns:** `steady`, `dailyPeak`, `spike` and `growth`, each with its own parameters.
- **Migration:** a table `migrations[n]` upgrades format `n` to `n+1`. When loading, the engine applies migrations in order up to the current version, then validates.
- **Debrief text** sits next to the scenario JSON, not inside the engine.
- **Numbers are illustrative.** Capacities and prices are marked as such in the UI.
- **Limits** (`engine/scenario/limits.ts`). Memory use must stay bounded, so that a small file can never crash the engine: `handle` turns exceptions into error events, but nothing can catch running out of memory or a stack overflow in a worker. The caps are: at most 32 nodes and 256 edges (in the architecture and after any incident or choice), 100 incidents, 32 operations per incident, 32 available choices, 16 edges per `addNode`, 64 routes, and ids of at most 64 characters (node ids and types, edge ends, the entry, the node references in operations, and choice ids; each tick's metrics repeat node ids once per path and per node). Numbers that drive the work per tick are capped too: at most 1,024 `servers` or `cores` (Erlang C loops once per server; `mmcQueue` also skips the loop above 100,000 servers, where the wait probability is below 1e-10), and at most 1e8 users and 1,000 requests per user per second, so the offered rate stays finite. A run has at most 3,600 ticks (`timeline.durationTicks`, one simulated hour; the shipped scenarios use 300 and 600), because the UI keeps every tick's metrics for its graphs (ADR 0005); incident ticks and spikes must lie within the timeline, so they are bounded by it too. Array caps are checked before the elements, so a huge or sparse array gives one error. The route cap is needed because the engine traces every route from the entry each tick (end-to-end latency, ADR 0004), and chained diamonds give 2^k routes from 2k nodes: 15 of them fit in 31 nodes and would give 65,535. The count is not of end-to-end routes: each partial route from the entry (to any node, so a 10-node chain counts 10) and each retried variant counts once (a route over edges with R₁, R₂, … retries counts 1 + ΣRᵢ times; negative retries count as 0). That is exactly what the path tracing builds (a test checks they agree; edge `classes` are ignored, so with them it is an upper bound), so one tick lists at most 2 × 64 paths. Every node counts at least one route, so the route cap must stay at or above the node cap. The schema rejects a scenario over a cap at load, and the replay of its incidents rejects an incident that would exceed one; at run time an `addNode`, `addEdge` or `insertNode` that would break one is rejected; and `step` refuses a revived state that breaks one (including too many incidents or operations, an over-long id, a negative or malformed `retries`, `retriesInFlight` that is not exactly `retries` long, or malformed `classes`) with a "corrupt simulation state" error, checking both before the tick's changes and after them, on the graph it is about to trace.

## 2. Component interface

```ts
type RequestClass = 'read' | 'write';
type Rates = Record<RequestClass, number>;          // requests per second

interface ComponentType<Config, State> {
  type: string;                                     // "cache"
  configSchema: z.ZodType<Config>;
  initialState(config: Config): State;              // plain JSON
  step(input: {
    config: Config;
    state: State;
    health: Health;                                 // 'up' | 'degraded' | 'down', plus a factor
    arrivals: Rates;                                // from upstream this tick
    tickSeconds: number;
  }): {
    state: State;
    served: Rates;
    failed: Rates;
    forwarded: Rates;                               // part of served sent on; the core splits each class equally over the node's edges that carry it
    latency: Record<RequestClass, { p50Ms: number; p99Ms: number }>;  // own latency per class: shared queue wait + that class's service time, ≤ timeout
    utilisation: number;                            // not capped
    backlog: number;                                // requests queued at the end of the tick
    wastedShare?: number;                           // share of capacity spent on requests that had already timed out, 0 to 1; absent = none
  };
  monthlyCostUsd(config: Config): number;           // illustrative
}
```

What each component type does:

| Type | Behaviour |
|---|---|
| `loadBalancer` | Passes traffic through with a small fixed latency. Returns errors when no healthy server is behind it. Load shedding: `shedReadShare` (0 to 1, default 0) of the arriving reads is turned away at once. Those reads count as failed, have no latency and use none of its capacity; writes are never shed. They are user-facing failures only at the entry: at the entry, nobody retries them; behind an edge with retries, they would be retried like any failure. With 0 the numbers are exactly as without the field. Simplification: turned-away visitors do not come back later. |
| `appServer` | M/M/c queue with `servers` instances. Applies timeouts. (Retries belong to edges, not to components: see `retries` in section 1.) |
| `cache` | Serves everything it accepts. Read hits (`hitRate × reads`, scaled down by warmth and the write share) end at the cache; misses and all writes are forwarded. Writes invalidate entries, which lowers the hit rate when the load is write-heavy. When the cache goes down it is bypassed: everything arriving or queued counts as served and is forwarded, nothing fails, and the hit rate drops to 0. When it comes back, it starts cold and warms up gradually. |
| `database` | M/M/c queue with `cores`, and separate service times for reads and writes. An index lowers read time, raises write time and uses more storage (`storageGb`, which adds to the illustrative cost). A bigger server means more cores (the service times stay the same). `abandonedWorkShare` (0 to 0.9, default 0) is how much of a query's work it still does when the query times out because the queue is full; the part of its capacity that goes to such queries is reported as `wastedShare`. With 0 the numbers are exactly as without the field (ADR 0002, item 7). |
| `readReplica` | A copy of the database: the database's config, queue model and illustrative price under another type name. The graph decides what reaches it (the `addReadReplica` choice connects it with a reads-only edge); writes that did reach it would be served as the database serves them. Simplifications: applying the primary's writes costs it nothing, and there is no replication lag in the numbers (the choice states lag as a written note). |

## 3. Operations, incidents and choices

```ts
type Operation =
  | { op: 'setConfig'; node: string; patch: object }
  | { op: 'setHealth'; node: string; health: 'up' | 'degraded' | 'down'; factor?: number }
  | { op: 'addNode';   node: NodeSpec; edges: EdgeSpec[] }   // each edge must touch the new node
  | { op: 'removeNode'; node: string }                       // and every edge touching it
  | { op: 'removeEdge'; from: string; to: string }           // e.g. cut app off from db
  | { op: 'addEdge';   from: string; to: string; retries?: number; classes?: RequestClass[] }
      // between two existing nodes, e.g. a reads-only edge to a replica
  | { op: 'insertNode'; node: NodeSpec; from: string; to: string };
      // replaces from→to by from→node (no retries) and node→to (keeps the
      // old edge's retries and its retries in flight), e.g. a cache on app→db;
      // rejected on an edge with `classes` that leave out a class, since the
      // new node would have no edge for that class

// The core's view of a choice (simulation/changes.ts); it is injected, see section 4.
interface ChoiceRecipe {
  label: string;
  notes: string[];  // effects we don't measure, e.g. "Users may see stale prices"
  isAvailable(state: SimState): boolean;
  operations(state: SimState): Operation[];
}
type ChoiceLookup = (id: string) => ChoiceRecipe | undefined;

interface Choice extends ChoiceRecipe {  // engine/choices/types.ts
  id: string;                            // "addCache"
  description: string;
}
```

- **Incidents** are operations scheduled at a given tick. They are applied at the start of that tick, before the flow, in file order, and each emits an `incident` event with its label. At load, `createSimulation` replays them on a scratch copy, through the same code that applies them at run time (`simulation/operations.ts`), so there is one implementation of the rules. Problems have paths such as `incidents[0].operations[1].patch.cores`. The load-time replay reports every problem; at run time each incident is all or nothing.
- **Incidents that change nothing.** When an incident's operations are applied but leave every node (id, type, health, config, component state) and every edge (retries, classes, retries in flight) exactly as they were, its event is `{ kind: 'incident', text, noEffect: true }`. Example: Cold cache's tick 120 "The cache server is back, but empty" after the visitor already restarted the cache. The core compares plain data (`simulation/changes.ts`, key order ignored) and never names a component type. A rejected incident is not marked; the `rejected` event that follows it explains it.
- **Incidents are validated without choices.** At load the user's choices are unknown, so incidents are checked against the scenario as written. An incident that conflicts with an earlier choice (e.g. `removeEdge app→db` after the user inserted a cache on that edge) is rejected at run time with a `rejected` event; it never throws.
- **Choices** are recipes that turn into operations, registered in `engine/choices/registry.ts`. The engine only applies operations. A choice acts on the first node of the component type it needs, in declaration order (shedding is the exception: it acts on the entry). `addCache` is an `insertNode` on `app→db`; if the app also has a reads-only edge to a read replica, it adds `removeEdge app→replica` and `addEdge cache→replica` (reads only, with the old edge's retries), so the cache sits in front of both. Retries in flight on `app→replica` are lost with that edge (see "Lost retries" below). `addReadReplica` is a single `addNode`: a `readReplica` as big as the database, fed by a reads-only edge from the start of the first edge into the database that carries every class (the app, or the cache in front of the database), with that edge's retries; it copies the database's `abandonedWorkShare` too. `addDatabaseIndex` is a `setConfig` on the database plus one on each read replica, each scaling that node's own service times and storage: an index built on the primary is replicated, so "replica, then index" gives the same replica as "index, then replica". `upgradeDatabase` is a `setConfig` doubling the database's cores (capped at 64) plus one for each read replica below the cap, each doubling that node's own cores, so a replica stays as big as the database and "replica, then upgrade" gives the same replica as "upgrade, then replica"; it is available while the database is below the cap. `shedBrowsing` is a `setConfig` of `shedReadShare: 0.6` on the entry node, offered only if the entry is a load balancer (at the entry, nobody retries the turned-away reads; behind an edge with retries, they would be retried like any failure), available while its share is 0; `stopShedding` sets it back to 0 and is available while it is above 0. The share was measured in Cold cache, with shedding from tick 60: 0.5 leaves the database at 102.5% during the outage, 0.6 gives 93.5% and 0.7 84.5%, so 0.6 is the smallest that keeps it below 100% (`CHOICE_TUNING.shedReadShare`). `restartCache` is a `setHealth` up on the first cache that is down and has warmth 0 (it has lost its contents), available while one is. In the crash tick itself it is not available: the incident runs before the actions and the warmth only drops when the cache steps, so a restart then would undo the crash. A restarted cache comes back cold and warms up. `stopRetries` replaces each edge with retries into the database or a read replica by the same edge without them (`removeEdge`, then `addEdge` with the same classes), so the retries in flight on them are lost; it is available while there is such an edge. `skipAbandonedRequests` is a `setConfig` of `abandonedWorkShare: 0` on the database and on each read replica where it is above 0, and is available while there is one.
- **Every operation is validated** against the operation schema when it is applied, whether it comes from a scenario, a saved state or a choice. A malformed one (an unknown `op`, edge retries above 5, ...) is rejected, never thrown.
- **No duplicate edges.** The same `from→to` may appear at most once, in the architecture and after any `addNode`, `addEdge` or `insertNode`, so `removeEdge` removes at most one edge. `addEdge` also rejects unknown nodes, an edge into the entry node and cycles.
- **Every class routed, per change.** After all of a change's operations are applied, every node with outgoing edges must still have one for each class. This is checked once per incident or choice, not per operation, so a change may remove an edge and then add its replacement.
- **All or nothing.** The operations of one incident or one choice are applied together; if any is rejected, none is, and a `rejected` event says why.
- **Lost retries.** Retries in flight on a removed edge (`removeEdge`, or `removeNode` taking its edges) count as user-facing failures in that tick. If a choice causes this, a `note` event says how many, unless it is below 0.05 a second. `insertNode` loses none: they move to the `node→to` edge and still reach `to`.
- **Caveat: a removed node's backlog is lost.** The core cannot read inside a component's state, so the requests queued in a node removed by `removeNode` are not counted anywhere, and conservation falls short by that node's last reported backlog. No choice removes a node; only an incident can.

## 4. Engine interface

```ts
// Pure core (engine/simulation/): never imports the choices module (ADR 0003)
createSimulation(scenario: Scenario): CreateSimulationResult  // builds the graph, replays incidents
step(state: SimState, actions: Action[], choices: ChoiceLookup): { state: SimState; metrics: TickMetrics }
// Within a tick: incidents due this tick, then actions in order, then the flow.

// Session (engine/session.ts): binds the choices registry to the core
createSimulation(scenario: Scenario): CreateSimulationResult  // core + availableChoices[i]: unknown choice "x"
step(state: SimState, actions: Action[] = []): { state: SimState; metrics: TickMetrics }  // core step with getChoice

type Action = { type: 'choose'; choiceId: string }          // must be in the scenario's availableChoices
            | { type: 'setTraffic'; multiplier: number };   // clamped to [0, 10]
// Each action is checked against ActionSchema (zod). A malformed or unknown
// action becomes a 'rejected' event ("Unknown action: ..."), never a throw.

interface TickMetrics {                             // src/engine/simulation/metrics.ts; all rates in rps
  tick: number;
  offeredRps: { total: number; read: number; write: number };  // user traffic after the multiplier
  completedRps: number;                             // Σ over nodes of served − forwarded
  failedRps: number;                                // user-facing: failures no one will retry
  retryRps: number;                                 // retries that reached their target this tick
  pendingRetryRps: number;                          // failed this tick, retried next tick (not yet failed for good)
  errorRate: number;                                // failed / (completed + failed); 0 when nothing finished
  latency: { p50Ms: number; p99Ms: number };        // end-to-end, successful requests only (ADR 0004); 0 when nothing completed
  paths: Array<{
    nodes: string[];                                // entry → node where the requests complete
    class: RequestClass;
    attempt: number;                                // 0 first try; k ≥ 1 succeeded on retry k (+ k ticks of latency)
    shareOfCompleted: number;                       // shares sum to 1 when something completed
    p50Ms: number;                                  // Σ of the nodes' p50s for the class, + retry delay
    p99Ms: number;                                  // Σ of the nodes' p99s for the class, + retry delay
  }>;
  monthlyCostUsd: number;                           // illustrative: Σ of each node's monthlyCostUsd(config)
  nodes: Record<string, {
    arrivalsRps: number;
    servedRps: number;
    failedRps: number;                              // retried or not
    forwardedRps: number;
    utilisation: number;                            // not capped
    backlog: number;
    wastedShare?: number;                           // as reported by the component; only present when above 0
    p50Ms: number;                                  // own latency for display: class latencies weighted by served
    p99Ms: number;
    health: { status: 'up' | 'degraded' | 'down'; factor: number };
  }>;
  edges: Array<{                                    // in the state's edge order for this tick (≤ MAX_EDGES, 256)
    from: string;
    to: string;
    firstAttemptRps: number;                        // what `from` forwarded along the edge (its equal share of each class it carries)
    retryRps: number;                               // retries that reached `to` over this edge this tick
  }>;
  // For every node: arrivalsRps = Σ over incoming edges of (firstAttemptRps + retryRps),
  // plus offeredRps.total at the entry. So the UI can label an edge with its retries.
  events: Array<{ kind: 'incident' | 'choice' | 'note' | 'rejected'; text: string;
                  noEffect?: true }>;           // only on an incident that changed no node or edge
  // A bad action (unknown or unavailable choice, ...) never throws: it becomes a 'rejected' event.
}

// Message API (src/engine/api.ts, ADR 0003): the only thing the UI uses
handle(engine: EngineState | null, command: unknown): { engine: EngineState | null; events: EngineEvent[] }
// Pure and never throws, so it can run in a Web Worker. `engine` is null until a
// scenario loads; the caller keeps the returned engine and passes it back with the
// next command. Returned objects may share structure with the input and earlier
// results: treat them as immutable (structured cloning in a worker makes this moot).

interface EngineState {                             // plain JSON: can be saved, revived, posted
  scenario: Scenario;
  initial: SimState;                                // the state right after loading, for reset
  current: SimState;
}
// The engine state is mostly trusted. Before step and reset, handle checks only that
// scenario is present and that current/initial tick and durationTicks are safe
// non-negative integers ("corrupt engine state: ..." error otherwise).

type Command =                                      // untrusted: checked with zod (strict objects)
  | { type: 'load'; scenario: unknown }             // validated by loadScenario and createSimulation
  | { type: 'step'; ticks: number;                  // integer, 1..MAX_TICKS_PER_STEP (600)
      actions?: Action[] }                          // at most MAX_ACTIONS_PER_STEP (32)
  | { type: 'reset' };                              // back to `initial`
// The actions apply on the first tick of the step only. So a choice can only be
// applied by advancing at least one tick: making a decision always moves time on.
// The run is finished when tick >= durationTicks; the step that gets there stops
// early. Stepping a finished run is an error; reset to run it again.

type EngineEvent =
  | { type: 'loaded'; scenario: ScenarioSummary; state: SimState; choices: ChoiceInfo[] }  // after load and after reset
  | { type: 'ticked'; state: SimState; metrics: TickMetrics[]; choices: ChoiceInfo[] }     // one TickMetrics per tick run
  | { type: 'finished' }                            // follows the ticked event of the step that reached the end
  | { type: 'error'; message: string; path?: string };

interface ScenarioSummary {
  id: string; title: string; summary: string;
  app: ScenarioApp;                                 // app name and domain names of read and write requests
  durationTicks: number;                            // from the simulation state, like finishing
  compressedTime?: string;                          // e.g. "about 6 months"; left out when absent
}
interface ChoiceInfo { id: string; label: string; description: string; available: boolean }
// In scenario order, read from the simulation state's availableChoices (the same
// list step uses to accept a choice).

// Two levels of rejection:
// 1. A malformed command (bad shape, ticks out of range, too many or malformed
//    actions, no scenario loaded, finished run, corrupt state) is rejected as a
//    whole: error events only, no ticks run, the engine comes back unchanged.
// 2. A well-formed action that cannot be applied (e.g. a choice that is not
//    available now) does not stop the step: it comes back as a 'rejected'
//    TickEvent in ticked.metrics[0].events. The UI must look there.
```

## Settled modelling choices

These were open points in the first draft. All are decided; the simplifications among them are listed in ADR 0002, "Known simplifications".

1. **ρmax = 0.98** for joining the steady-state and backlog models (ADR 0002, item 6). The cost is a small flat stretch in latency between 98% and 100% utilisation.
2. **Retries take one tick (one simulated second)** to come back. This is simple and deterministic. Retries add load to a failing component and slow its recovery. By default timed-out work is free, so they cannot keep it down by themselves; with `abandonedWorkShare` above 0 on the database they can, which is a retry storm (ADR 0002, item 7).
3. **Thread holding is left out of the first version.** A slow database does not use up app-server capacity. A later "slow query in a release" scenario would need it.
4. **Compressed time** in Growing pains: 600 ticks stand for about 6 months of growth, and the UI labels it.
