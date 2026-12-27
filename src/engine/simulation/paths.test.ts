import { describe, expect, it } from "vitest";

import type { ClassLatency, Rates } from "../components/types.ts";
import { tracePaths, type FlowPath, type PathInput, type PathNodeInput, type RetryArrival } from "./paths.ts";

/** The same latency for both classes. */
function same(p50Ms: number, p99Ms = p50Ms): ClassLatency {
  return { read: { p50Ms, p99Ms }, write: { p50Ms, p99Ms } };
}

/** A node that passes on everything it serves. */
function passThrough(served: Rates, p50Ms: number, p99Ms = p50Ms): PathNodeInput {
  return { served, forwarded: served, latency: same(p50Ms, p99Ms) };
}

/** A node that completes everything it serves. */
function leaf(served: Rates, p50Ms: number, p99Ms = p50Ms): PathNodeInput {
  return { served, forwarded: { read: 0, write: 0 }, latency: same(p50Ms, p99Ms) };
}

/** Builds the input from a list of nodes (in topological order) and edges. */
function input(
  nodes: Array<[string, PathNodeInput]>,
  edges: Array<[string, string]>,
  retries: RetryArrival[] = [],
): PathInput {
  const order = nodes.map(([id]) => id);
  return {
    entry: order[0] ?? "",
    order,
    nodes: new Map(nodes),
    outEdges: new Map(order.map((id) => [id, edges.filter(([from]) => from === id).map(([from, to]) => ({ from, to }))])),
    retries,
    tickSeconds: 1,
  };
}

/** A compact label: "class: a>b>c", with " (retry k)" for retried flow. */
const label = (p: FlowPath): string =>
  `${p.class}: ${p.nodes.join(">")}${p.attempt > 0 ? ` (retry ${p.attempt})` : ""}`;

/** The paths as label → weight. */
function weights(paths: FlowPath[]): Record<string, number> {
  return Object.fromEntries(paths.map((p) => [label(p), p.weightRps]));
}

function find(paths: FlowPath[], wanted: string): FlowPath {
  const path = paths.find((p) => label(p) === wanted);
  if (path === undefined) throw new Error(`no path ${wanted}`);
  return path;
}

const totalWeight = (paths: FlowPath[]): number => paths.reduce((acc, p) => acc + p.weightRps, 0);

/** Σ over nodes of served − forwarded: what step.ts counts as completedRps. */
function completed(nodes: Array<[string, PathNodeInput]>): number {
  return nodes.reduce(
    (acc, [, n]) => acc + n.served.read + n.served.write - n.forwarded.read - n.forwarded.write,
    0,
  );
}

describe("tracePaths", () => {
  it("a chain has one path per class, with the summed latencies", () => {
    const rates = { read: 90, write: 10 };
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough(rates, 1, 2)],
      ["app", passThrough(rates, 3, 10)],
      ["db", leaf(rates, 8, 40)],
    ];
    const paths = tracePaths(
      input(nodes, [
        ["lb", "app"],
        ["app", "db"],
      ]),
    );
    expect(paths).toEqual([
      { nodes: ["lb", "app", "db"], class: "read", attempt: 0, weightRps: 90, p50Ms: 12, p99Ms: 52 },
      { nodes: ["lb", "app", "db"], class: "write", attempt: 0, weightRps: 10, p50Ms: 12, p99Ms: 52 },
    ]);
  });

  it("adds up each class's own node latencies: a read path uses read latencies, a write path write latencies", () => {
    const rates = { read: 90, write: 10 };
    const db: PathNodeInput = {
      served: rates,
      forwarded: { read: 0, write: 0 },
      latency: { read: { p50Ms: 5, p99Ms: 9 }, write: { p50Ms: 20, p99Ms: 30 } },
    };
    const paths = tracePaths(input([["lb", passThrough(rates, 1, 2)], ["db", db]], [["lb", "db"]]));
    expect(find(paths, "read: lb>db")).toMatchObject({ p50Ms: 6, p99Ms: 11 });
    expect(find(paths, "write: lb>db")).toMatchObject({ p50Ms: 21, p99Ms: 32 });
  });

  // lb -> app -> cache -> db, 90 reads and 10 writes, 0.81 of reads hit.
  const cacheNodes = (cache: PathNodeInput, db: PathNodeInput): Array<[string, PathNodeInput]> => [
    ["lb", passThrough({ read: 90, write: 10 }, 1)],
    ["app", passThrough({ read: 90, write: 10 }, 3)],
    ["cache", cache],
    ["db", db],
  ];
  const cacheEdges: Array<[string, string]> = [
    ["lb", "app"],
    ["app", "cache"],
    ["cache", "db"],
  ];
  const warmCache: PathNodeInput = {
    served: { read: 90, write: 10 },
    forwarded: { read: 90 * 0.19, write: 10 },
    latency: same(1),
  };

  it("a cache with a 0.81 hit share gives two read paths with the right weights", () => {
    const nodes = cacheNodes(warmCache, leaf({ read: 90 * 0.19, write: 10 }, 8, 30));
    const paths = tracePaths(input(nodes, cacheEdges));
    const w = weights(paths);
    expect(Object.keys(w)).toEqual(["read: lb>app>cache", "read: lb>app>cache>db", "write: lb>app>cache>db"]);
    expect(w["read: lb>app>cache"]).toBeCloseTo(72.9, 9);
    expect(w["read: lb>app>cache>db"]).toBeCloseTo(17.1, 9);
    expect(w["write: lb>app>cache>db"]).toBeCloseTo(10, 9);
    expect(find(paths, "read: lb>app>cache").p50Ms).toBe(5);
    expect(find(paths, "read: lb>app>cache>db").p50Ms).toBe(13);
    expect(find(paths, "read: lb>app>cache>db").p99Ms).toBe(35);
    expect(totalWeight(paths)).toBeCloseTo(completed(nodes), 9);
  });

  it("a down database: its paths are listed with weight 0, the cache hits keep theirs", () => {
    const nodes = cacheNodes(warmCache, leaf({ read: 0, write: 0 }, 0));
    const w = weights(tracePaths(input(nodes, cacheEdges)));
    expect(w).toEqual({
      "read: lb>app>cache": expect.closeTo(72.9, 9) as number,
      "read: lb>app>cache>db": 0,
      "write: lb>app>cache>db": 0,
    });
  });

  it("a bypassed (down) cache adds 0 ms and completes nothing", () => {
    const bypassed = passThrough({ read: 90, write: 10 }, 0);
    const nodes = cacheNodes(bypassed, leaf({ read: 90, write: 10 }, 8, 30));
    const paths = tracePaths(input(nodes, cacheEdges));
    expect(weights(paths)).toEqual({ "read: lb>app>cache>db": 90, "write: lb>app>cache>db": 10 });
    // lb 1 + app 3 + cache 0 + db 8.
    expect(find(paths, "read: lb>app>cache>db").p50Ms).toBe(12);
  });

  // lb -> a -> d and lb -> b -> d.
  const diamondEdges: Array<[string, string]> = [
    ["lb", "a"],
    ["lb", "b"],
    ["a", "d"],
    ["b", "d"],
  ];

  it("a diamond has one path per route into the join, split as the traffic was", () => {
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 100, write: 20 }, 1)],
      ["a", passThrough({ read: 50, write: 10 }, 2)],
      ["b", passThrough({ read: 50, write: 10 }, 20)],
      ["d", leaf({ read: 100, write: 20 }, 5)],
    ];
    const paths = tracePaths(input(nodes, diamondEdges));
    expect(weights(paths)).toEqual({
      "read: lb>a>d": 50,
      "read: lb>b>d": 50,
      "write: lb>a>d": 10,
      "write: lb>b>d": 10,
    });
    expect(find(paths, "read: lb>a>d").p50Ms).toBe(8);
    expect(find(paths, "read: lb>b>d").p50Ms).toBe(26);
  });

  it("a diamond whose branches deliver unequal flow splits the join's completions by flow", () => {
    // b loses half of what it got (failures), so d sees 50 from a and 25 from b,
    // and serves only 60 of those 75.
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 100, write: 0 }, 1)],
      ["a", passThrough({ read: 50, write: 0 }, 2)],
      ["b", passThrough({ read: 25, write: 0 }, 2)],
      ["d", leaf({ read: 60, write: 0 }, 5)],
    ];
    const paths = tracePaths(input(nodes, diamondEdges));
    const w = weights(paths);
    expect(w["read: lb>a>d"]).toBeCloseTo(40, 9);
    expect(w["read: lb>b>d"]).toBeCloseTo(20, 9);
    expect(totalWeight(paths)).toBeCloseTo(completed(nodes), 9);
  });

  it("served = 0 upstream: nothing continues, but a node draining its queue still has its completions counted", () => {
    // The app is down (serves nothing); the db drains 30 reads queued earlier.
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 100, write: 0 }, 1)],
      ["app", passThrough({ read: 0, write: 0 }, 0)],
      ["db", leaf({ read: 30, write: 0 }, 8)],
    ];
    const paths = tracePaths(
      input(nodes, [
        ["lb", "app"],
        ["app", "db"],
      ]),
    );
    expect(weights(paths)).toEqual({ "read: lb>app>db": 30, "write: lb>app>db": 0 });
  });

  it("a node no route reaches gets a path of its own for what it still completes", () => {
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 10, write: 0 }, 1)],
      ["app", leaf({ read: 10, write: 0 }, 3)],
      ["orphan", leaf({ read: 4, write: 0 }, 8)],
    ];
    const paths = tracePaths(input(nodes, [["lb", "app"]]));
    expect(weights(paths)).toEqual({
      "read: lb>app": 10,
      "read: orphan": 4,
      "write: lb>app": 0,
      "write: orphan": 0,
    });
  });

  it("a node with no outgoing edges completes what it forwards, as in step.ts", () => {
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 10, write: 2 }, 1)],
      ["app", passThrough({ read: 10, write: 2 }, 3)],
    ];
    expect(weights(tracePaths(input(nodes, [["lb", "app"]])))).toEqual({ "read: lb>app": 10, "write: lb>app": 2 });
  });

  it("retries count on the route through their edge, starting at the entry, as their own path", () => {
    // app forwards 80 reads to db; 20 retried reads (first retry) also arrive
    // at db over app -> db. db serves 90 of the 100: 72 first attempts and
    // 18 retries, on the same route but listed apart.
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 80, write: 0 }, 1)],
      ["app", passThrough({ read: 80, write: 0 }, 3)],
      ["db", leaf({ read: 90, write: 0 }, 8)],
    ];
    const retries = [{ from: "app", to: "db", attempt: 1, rates: { read: 20, write: 0 } }];
    const paths = tracePaths(
      input(
        nodes,
        [
          ["lb", "app"],
          ["app", "db"],
        ],
        retries,
      ),
    );
    // No zero-weight retried write path: only first attempts are listed at 0.
    expect(weights(paths)).toEqual({
      "read: lb>app>db": expect.closeTo(72, 9) as number,
      "read: lb>app>db (retry 1)": expect.closeTo(18, 9) as number,
      "write: lb>app>db": 0,
    });
    expect(totalWeight(paths)).toBeCloseTo(completed(nodes), 9);
  });

  it("a request that succeeds on retry k adds k ticks to its p50 and p99", () => {
    const nodes: Array<[string, PathNodeInput]> = [
      ["app", passThrough({ read: 0, write: 10 }, 3, 6)],
      ["db", leaf({ read: 0, write: 40 }, 8, 30)],
    ];
    const retries: RetryArrival[] = [
      { from: "app", to: "db", attempt: 1, rates: { read: 0, write: 20 } },
      { from: "app", to: "db", attempt: 2, rates: { read: 0, write: 10 } },
    ];
    const base = { ...input(nodes, [["app", "db"]], retries), tickSeconds: 2 };
    const paths = tracePaths(base);
    expect(weights(paths)).toEqual({
      "read: app>db": 0,
      "write: app>db": 10,
      "write: app>db (retry 1)": 20,
      "write: app>db (retry 2)": 10,
    });
    expect(find(paths, "write: app>db")).toMatchObject({ p50Ms: 11, p99Ms: 36 });
    // tickSeconds 2: 2000 ms per retry.
    expect(find(paths, "write: app>db (retry 1)")).toMatchObject({ p50Ms: 2011, p99Ms: 2036 });
    expect(find(paths, "write: app>db (retry 2)")).toMatchObject({ p50Ms: 4011, p99Ms: 4036 });
  });

  it("retried flow keeps its attempt as it travels on, and attempts on two edges add up", () => {
    // Retries (attempt 1) on lb -> app; app forwards everything to db, where
    // retries (attempt 1) on app -> db also arrive.
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 60, write: 0 }, 1)],
      ["app", passThrough({ read: 80, write: 0 }, 2)],
      ["db", leaf({ read: 120, write: 0 }, 5)],
    ];
    const retries: RetryArrival[] = [
      { from: "lb", to: "app", attempt: 1, rates: { read: 20, write: 0 } },
      { from: "app", to: "db", attempt: 1, rates: { read: 40, write: 0 } },
    ];
    const paths = tracePaths(
      input(
        nodes,
        [
          ["lb", "app"],
          ["app", "db"],
        ],
        retries,
      ),
    );
    // At app: 60 first attempts and 20 retries (shares 0.75 / 0.25), all
    // forwarded. The 40 retries on app -> db follow those shares: 30 on
    // attempt 0 + 1 = 1 and 10 on attempt 1 + 1 = 2. So db sees 60 on
    // attempt 0, 20 + 30 = 50 on attempt 1 and 10 on attempt 2.
    expect(weights(paths)).toEqual({
      "read: lb>app>db": expect.closeTo(60, 9) as number,
      "read: lb>app>db (retry 1)": expect.closeTo(50, 9) as number,
      "read: lb>app>db (retry 2)": expect.closeTo(10, 9) as number,
      "write: lb>app>db": 0,
    });
    expect(find(paths, "read: lb>app>db (retry 2)").p50Ms).toBe(2008);
    expect(totalWeight(paths)).toBeCloseTo(completed(nodes), 9);
  });

  it("retries in a diamond follow the sending node's route mix", () => {
    // Retries on b -> d go to the route lb>b>d only; d completes everything.
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 100, write: 0 }, 1)],
      ["a", passThrough({ read: 50, write: 0 }, 2)],
      ["b", passThrough({ read: 50, write: 0 }, 2)],
      ["d", leaf({ read: 130, write: 0 }, 5)],
    ];
    const retries = [{ from: "b", to: "d", attempt: 1, rates: { read: 30, write: 0 } }];
    const w = weights(tracePaths(input(nodes, diamondEdges, retries)));
    expect(w["read: lb>a>d"]).toBeCloseTo(50, 9);
    expect(w["read: lb>b>d"]).toBeCloseTo(50, 9);
    expect(w["read: lb>b>d (retry 1)"]).toBeCloseTo(30, 9);
    expect(w["read: lb>a>d (retry 1)"]).toBeUndefined();
  });

  it("the weights always sum to Σ(served − forwarded)", () => {
    const nodes: Array<[string, PathNodeInput]> = [
      ["lb", passThrough({ read: 100, write: 30 }, 1)],
      ["a", { served: { read: 50, write: 15 }, forwarded: { read: 20, write: 15 }, latency: same(1) }],
      ["b", passThrough({ read: 40, write: 5 }, 2)],
      ["d", leaf({ read: 55, write: 21 }, 5)],
    ];
    const retries = [
      { from: "a", to: "d", attempt: 1, rates: { read: 7, write: 3 } },
      { from: "a", to: "d", attempt: 2, rates: { read: 2, write: 1 } },
    ];
    const paths = tracePaths(input(nodes, diamondEdges, retries));
    expect(totalWeight(paths)).toBeCloseTo(completed(nodes), 9);
  });
});
