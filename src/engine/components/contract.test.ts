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
    ["wastedShare", result.wastedShare ?? 0],
  ];
}

function expectFiniteAndNonNegative(result: ComponentStepResult<unknown>): void {
  for (const [name, value] of numbersOf(result)) {
    expect(Number.isFinite(value), `${name} = ${value}`).toBe(true);
    expect(value, name).toBeGreaterThanOrEqual(0);
  }
}

/**
 * Configs checked besides the defaults, for settings that change how a type
 * handles requests (load shedding, work wasted on abandoned requests), so they keep the contract too.
 */
const EXTRA_CONFIGS: Readonly<Record<string, readonly object[]>> = {
  loadBalancer: [{ shedReadShare: 0.6 }],
  database: [{ abandonedWorkShare: 0.5 }],
};

/** Every registered type with its default config, then its extra configs. */
const CASES: Array<[string, object]> = componentTypeNames().flatMap((name) => [
  [name, {}] as [string, object],
  ...(EXTRA_CONFIGS[name] ?? []).map((input): [string, object] => [name, input]),
]);

function setUp(name: string, input: object): { component: AnyComponentType; config: unknown } {
  const component = getComponentType(name);
  if (component === undefined) throw new Error(`not registered: ${name}`);
  // Every first-version type has defaults for all fields.
  return { component, config: component.configSchema.parse(input) };
}

describe.each(CASES)("component contract: %s %j", (name, input) => {
  const { component, config } = setUp(name, input);
  const initial = component.initialState(config);

  const step = (arrivals: Rates, health: ComponentHealth = UP, state: unknown = initial) =>
    component.step({ config, state, health, arrivals, tickSeconds: 1 });

  it("has a matching type name", () => {
    expect(component.type).toBe(name);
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

  /**
   * A state with a non-empty backlog of known class, built by a few
   * overloaded ticks. Each class's backlog is tracked as what arrived or was
   * queued of it minus what was served or failed, because the backlog need
   * not have the mix of the arrivals (a load balancer that sheds reads
   * queues relatively more writes).
   */
  function backlogged(overload: Rates): { state: unknown; backlog: Rates } {
    let state = initial;
    let backlog: Rates = ZERO;
    for (let i = 0; i < 3; i++) {
      const result = step(overload, UP, state);
      state = result.state;
      const before = backlog;
      const left = (c: RequestClass) =>
        Math.max(0, overload[c] + before[c] / TICK_SECONDS - result.served[c] - result.failed[c]) * TICK_SECONDS;
      backlog = { read: left("read"), write: left("write") };
      expect(backlog.read + backlog.write).toBeCloseTo(result.backlog);
    }
    return { state, backlog };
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

  // Over one step a backlog in the wrong class cannot be seen: only later
  // ticks serve it. So fill the queue with a changing mix, drain it, and
  // compare what went in and out of each class.
  it("conserves each class over a run with a changing mix, once the backlog has drained", () => {
    const mix = [READ_OVERLOAD, WRITE_OVERLOAD, OVERLOAD, MODERATE, { read: 0, write: 100 }, { read: 100, write: 0 }];
    const drain: Rates[] = Array.from({ length: 200 }, () => ZERO);
    let state = initial;
    let backlog = 0;
    const into = { read: 0, write: 0 };
    const out = { read: 0, write: 0 };
    for (const arrivals of [...mix, ...drain]) {
      const result = step(arrivals, UP, state);
      state = result.state;
      backlog = result.backlog;
      for (const c of CLASSES) {
        into[c] += arrivals[c] * TICK_SECONDS;
        out[c] += (result.served[c] + result.failed[c]) * TICK_SECONDS;
      }
    }
    expect(backlog).toBeLessThan(1e-6);
    for (const c of CLASSES) {
      expect(Math.abs(out[c] - into[c]), c).toBeLessThanOrEqual(tolerance(into[c]) + 1e-6);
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

  it("never wastes more than its whole capacity", () => {
    for (const { health, arrivals, state, label } of cases) {
      expect(step(arrivals, health, state).wastedShare ?? 0, `${health.status}, ${label}`).toBeLessThanOrEqual(1);
    }
  });

  it("has a positive, finite cost", () => {
    const cost = component.monthlyCostUsd(config);
    expect(Number.isFinite(cost)).toBe(true);
    expect(cost).toBeGreaterThan(0);
  });
});
