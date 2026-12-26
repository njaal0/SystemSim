# Proposal: scenario format, component interface, engine interface

- **Status:** Draft for Njål's review
- **Date:** 2026-12-26

The code below shows the shape of each interface, not the final code. The decisions behind it are in ADRs 0001–0003.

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

- **Load patterns:** `steady`, `dailyPeak`, `spike` and `growth`, each with its own parameters.
- **Migration:** a table `migrations[n]` upgrades format `n` to `n+1`. When loading, the engine applies migrations in order up to the current version, then validates.
- **Debrief text** sits next to the scenario JSON, not inside the engine.
- **Numbers are illustrative.** Capacities and prices are marked as such in the UI.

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
    forwarded: Array<{ to: 'downstream'; rates: Rates }>;  // routed along the node's edges
    latency: { p50Ms: number; p99Ms: number; byClass?: ... };
    utilisation: number;
  };
  monthlyCostUsd(config: Config): number;           // illustrative
}
```

What each first-version component does:

| Type | Behaviour |
|---|---|
| `loadBalancer` | Passes traffic through with a small fixed latency. Returns errors when no healthy server is behind it. |
| `appServer` | M/M/c queue with `servers` instances. Applies timeouts and, optionally, retries towards the next component. |
| `cache` | Serves everything it accepts. Read hits (`hitRate × reads`, scaled down by warmth and the write share) end at the cache; misses and all writes are forwarded. Writes invalidate entries, which lowers the hit rate when the load is write-heavy. When the cache goes down it is bypassed: everything arriving or queued counts as served and is forwarded, nothing fails, and the hit rate drops to 0. When it comes back, it starts cold and warms up gradually. |
| `database` | M/M/c queue with `cores`, and separate service times for reads and writes. An index lowers read time and raises write time. A bigger server means more and faster cores. |

## 3. Operations, incidents and choices

```ts
type Operation =
  | { op: 'setConfig'; node: string; patch: object }
  | { op: 'setHealth'; node: string; health: 'up' | 'degraded' | 'down'; factor?: number }
  | { op: 'addNode';   node: NodeSpec; edges: EdgeSpec[] }
  | { op: 'removeNode'; node: string };

interface Choice {
  id: string;                                       // "addCache"
  label: string;
  isAvailable(state: SimState): boolean;
  operations(state: SimState): Operation[];
  notes: string[];  // effects we don't measure, e.g. "Users may see stale prices"
}
```

- **Incidents** are operations scheduled at a given tick.
- **Choices** are recipes that turn into operations. The engine only applies operations.

## 4. Engine interface

```ts
// Pure core
createSimulation(scenario: unknown): SimState        // validates, migrates, builds the graph
step(state: SimState, actions: Action[]): { state: SimState; metrics: TickMetrics }

type Action = { type: 'choose'; choiceId: string } | { type: 'setTraffic'; multiplier: number };

interface TickMetrics {
  tick: number;
  throughputRps: number;
  errorRate: number;
  latency: { p50Ms: number; p99Ms: number };        // end-to-end (ADR 0002, item 9)
  nodes: Record<string, { utilisation: number; arrivalsRps: number; backlog: number; p99Ms: number }>;
  monthlyCostUsd: number;
  events: Array<{ kind: 'incident' | 'choice' | 'note'; text: string }>;
}

// Message API (the only thing the UI uses)
type Command =
  | { type: 'load'; scenario: unknown }
  | { type: 'step'; ticks: number; actions?: Action[] }
  | { type: 'reset' };
type EngineEvent =
  | { type: 'loaded'; state: SimState }
  | { type: 'ticked'; state: SimState; metrics: TickMetrics[] }
  | { type: 'error'; message: string; path?: string };
```

## Open points for your review

1. **ρmax = 0.98** for joining the steady-state and backlog models (ADR 0002, item 6). The cost is a small flat stretch in latency between 98% and 100% utilisation.
2. **Retries take one tick (one simulated second)** to come back. This is simple and deterministic. A retry storm builds up over a few seconds rather than instantly.
3. **Thread holding is left out of the first version.** A slow database does not use up app-server capacity. Scenario 3 ("slow query in a release") would need it later.
4. **Compressed time** in Growing pains: 600 ticks stand for about 6 months of growth, and the UI labels it.
