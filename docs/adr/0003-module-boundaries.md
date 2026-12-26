# ADR 0003: Module boundaries and engine API style

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

The project starts small but has to be able to grow (CLAUDE.md, "Fixed requirements"). The boundaries that are expensive to change later are these: what the engine knows about, how components plug in, and how the UI talks to the engine.

## Decision

**One repo, one npm package, three modules:**

```
src/
  engine/     pure TypeScript, no DOM, no React
  scenarios/  scenario data (JSON) and their debrief text
  ui/         React app
```

- **Allowed dependencies:** `ui → engine`, `ui → scenarios`, `scenarios → engine`. Nothing else.
- **Only the public entry point.** Other modules import the engine only through `src/engine/index.ts`.
- **Enforced by lint:** an ESLint `no-restricted-imports` rule bans `ui` or `scenarios` imports inside `engine`, and bans deep imports into engine internals.
- **Enforced by the compiler:** `src/engine` has its own `tsconfig` with no `DOM` lib, so using `window` or `document` there is a type error.

**Extension points, each registered in one place:**

- **Component types:** every type (load balancer, app server, cache, database, and later queue, replica and so on) implements the same `ComponentType` contract and is registered in `engine/components/registry.ts`. The core loop never names a specific type.
- **Operations:** incidents and user choices change the system only through a small, closed set of serialisable **operations**, such as setting a node's config, setting its health, or adding or removing a node or edge. Incidents are operations scheduled in the scenario. Choices are named recipes that produce operations, registered in `engine/choices/registry.ts`. Choices are injected into the core's `step` via a lookup; `src/engine/session.ts` binds the registry.

**API style:**

- **Pure core:** `createSimulation(scenario)` gives the initial `SimState` (or errors), and `step(state, actions, choices)` gives `{ state, metrics }`. Plain functions with no side effects. These are sketches; the exact signatures are in `docs/design/engine-interfaces.md`.
- **Serialisable state:** `SimState` is plain JSON data (no classes, functions or `Map`s), so it survives `JSON.stringify` and `JSON.parse`.
- **Message API on top:** a thin layer, `handle(engine, command) → { engine, events }`, wraps the pure core. The caller holds the engine state; a Web Worker wrapper would hold it inside the worker. The UI uses only this layer. This means the engine can later move into a Web Worker, or be rewritten in another language, without changing the UI.

## Consequences

- Adding a component type means one module, one line in the registry, its tests and its UI representation. If it needs more than that, the boundaries need revisiting.
- Separate packages (a monorepo with workspaces) are deliberately **not** used yet. The lint and tsconfig rules give the same guarantees with less tooling, and they can be promoted to packages later.
