// The same checks over every registered component type. A new type gets these
// for free as soon as it is added to the registry.

import { describe, expect, it } from "vitest";

import { componentTypeNames, getComponentType, type AnyComponentType } from "./registry.ts";
import type { ComponentHealth, ComponentStepResult, Rates, RequestClass } from "./types.ts";

const UP: ComponentHealth = { status: "up", factor: 1 };
const DOWN: ComponentHealth = { status: "down", factor: 1 };
const DEGRADED: ComponentHealth = { status: "degraded", factor: 0.3 };

const ZERO: Rates = { read: 0, write: 0 };
const MODERATE: Rates = { read: 80, write: 20 };
/** Far above every default capacity. */
const OVERLOAD: Rates = { read: 4_000_000, write: 1_000_000 };
/** Single-class overloads, so the class of the backlog they build is known. */
const READ_OVERLOAD: Rates = { read: 5_000_000, write: 0 };
const WRITE_OVERLOAD: Rates = { read: 0, write: 5_000_000 };

const CLASSES: readonly RequestClass[] = ["read", "write"];
const TICK_SECONDS = 1;
/** Relative tolerance for comparing rates of up to millions of rps. */
const RELATIVE_TOLERANCE = 1e-9;

function tolerance(scale: number): number {
  return RELATIVE_TOLERANCE * scale + 1e-9;
}

/** Every number in a step result, with a name for failure messages. */
function numbersOf(result: ComponentStepResult<unknown>): Array<[string, number]> {
  return [
    ["served.read", result.served.read],
    ["served.write", result.served.write],
    ["failed.read", result.failed.read],
    ["failed.write", result.failed.write],
    ["forwarded.read", result.forwarded.read],
    ["forwarded.write", result.forwarded.write],
    ["latency.read.p50Ms", result.latency.read.p50Ms],
    ["latency.read.p99Ms", result.latency.read.p99Ms],
    ["latency.write.p50Ms", result.latency.write.p50Ms],
    ["latency.write.p99Ms", result.latency.write.p99Ms],
    ["utilisation", result.utilisation],
    ["backlog", result.backlog],
  ];
}

function expectFiniteAndNonNegative(result: ComponentStepResult<unknown>): void {
  for (const [name, value] of numbersOf(result)) {
    expect(Number.isFinite(value), `${name} = ${value}`).toBe(true);
    expect(value, name).toBeGreaterThanOrEqual(0);
  }
}

function setUp(name: string): { component: AnyComponentType; config: unknown } {
  const component = getComponentType(name);
  if (component === undefined) throw new Error(`not registered: ${name}`);
  // Every first-version type has defaults for all fields.
  return { component, config: component.configSchema.parse({}) };
}

describe.each(componentTypeNames())("component contract: %s", (name) => {
  const { component, config } = setUp(name);
  const initial = component.initialState(config);

  const step = (arrivals: Rates, health: ComponentHealth = UP, state: unknown = initial) =>
    component.step({ config, state, health, arrivals, tickSeconds: 1 });

  it("has a matching type name and a label", () => {
    expect(component.type).toBe(name);
    expect(component.label.length).toBeGreaterThan(0);
  });

  it("gives finite outputs for zero arrivals", () => {
    const result = step(ZERO);
    expectFiniteAndNonNegative(result);
    expect(result.served).toEqual(ZERO);
    expect(result.failed).toEqual(ZERO);
  });

  it("gives deep-equal output for the same input", () => {
    for (const arrivals of [ZERO, MODERATE, OVERLOAD]) {
      expect(step(arrivals)).toEqual(step(arrivals));
    }
  });


  it("keeps its state unchanged through a JSON round trip", () => {
    let state = initial;
    for (const arrivals of [MODERATE, OVERLOAD, ZERO]) {
      expect(JSON.parse(JSON.stringify(state))).toEqual(state);
      state = step(arrivals, UP, state).state;
    }
    const roundTripped: unknown = JSON.parse(JSON.stringify(state));
    expect(step(MODERATE, UP, roundTripped)).toEqual(step(MODERATE, UP, state));
  });

  it("gives finite, non-negative outputs in every situation", () => {
    for (const health of [UP, DEGRADED, DOWN]) {
      for (const arrivals of [ZERO, MODERATE, OVERLOAD]) {
        expectFiniteAndNonNegative(step(arrivals, health));
      }
    }
  });

  /** A state with a non-empty backlog of known class, built by a few overloaded ticks. */
  function backlogged(overload: Rates): { state: unknown; backlog: Rates } {
    let state = initial;
    let backlog = 0;
    for (let i = 0; i < 3; i++) {
      const result = step(overload, UP, state);
      state = result.state;
      backlog = result.backlog;
    }
    const total = overload.read + overload.write;
    return { state, backlog: { read: (backlog * overload.read) / total, write: (backlog * overload.write) / total } };
  }

  // Every health, starting empty and with a backlog, with arrivals of the
  // same mix and of a different mix (the backlog changes class).
  const starts = [
    { label: "empty", state: initial, backlog: ZERO },
    { label: "mixed backlog", ...backlogged(OVERLOAD) },
    { label: "write backlog", ...backlogged(WRITE_OVERLOAD) },
    { label: "read backlog", ...backlogged(READ_OVERLOAD) },
  ];
  const cases = [UP, DEGRADED, DOWN].flatMap((health) =>
    starts.flatMap((start) =>
      [ZERO, MODERATE, { read: 100, write: 0 }, { read: 0, write: 100 }, OVERLOAD].map((arrivals) => ({
        health,
        arrivals,
        ...start,
      })),
    ),
  );

  it("builds a non-empty backlog for the backlogged starts", () => {
    for (const start of starts.slice(1)) {
      expect(start.backlog.read + start.backlog.write, start.label).toBeGreaterThan(0);
    }
  });

  it("conserves requests: arrivals + backlog in = served + failed + backlog out", () => {
    for (const { health, arrivals, state, backlog, label } of cases) {
      const result = step(arrivals, health, state);
      const input = arrivals.read + arrivals.write + (backlog.read + backlog.write) / TICK_SECONDS;
      const output =
        result.served.read + result.served.write + result.failed.read + result.failed.write + result.backlog / TICK_SECONDS;
      expect(Math.abs(output - input), `${health.status}, ${label}`).toBeLessThanOrEqual(tolerance(input));
    }
  });

  it("never forwards more than it served, per class", () => {
    for (const { health, arrivals, state, label } of cases) {
      const result = step(arrivals, health, state);
      for (const c of CLASSES) {
        expect(result.forwarded[c], `${health.status}, ${label}, ${c}`).toBeLessThanOrEqual(
          result.served[c] + tolerance(result.served[c]),
        );
      }
    }
  });

  it("never serves or fails more of a class than arrived or was queued of it", () => {
    for (const { health, arrivals, state, backlog, label } of cases) {
      const result = step(arrivals, health, state);
      for (const c of CLASSES) {
        const available = arrivals[c] + backlog[c] / TICK_SECONDS;
        expect(result.served[c] + result.failed[c], `${health.status}, ${label}, ${c}`).toBeLessThanOrEqual(
          available + tolerance(available),
        );
      }
    }
  });

  it("gives finite, non-negative outputs with or without a backlog", () => {
    for (const { health, arrivals, state } of cases) {
      expectFiniteAndNonNegative(step(arrivals, health, state));
    }
  });

  it("keeps each class's latency within the timeout, with p50 ≤ p99", () => {
    // Every first-version type has a timeoutMs in its config.
    const timeoutMs = (config as { timeoutMs?: unknown }).timeoutMs;
    expect(typeof timeoutMs).toBe("number");
    for (const { health, arrivals, state, label } of cases) {
      const result = step(arrivals, health, state);
      for (const c of CLASSES) {
        const { p50Ms, p99Ms } = result.latency[c];
        const where = `${health.status}, ${label}, ${c}`;
        expect(p99Ms, where).toBeLessThanOrEqual(timeoutMs as number);
        expect(p50Ms, where).toBeLessThanOrEqual(p99Ms);
      }
    }
  });

  it("has a positive, finite cost", () => {
    const cost = component.monthlyCostUsd(config);
    expect(Number.isFinite(cost)).toBe(true);
    expect(cost).toBeGreaterThan(0);
  });
});
