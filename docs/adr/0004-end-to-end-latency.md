# ADR 0004: End-to-end latency from path percentiles

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

Every component reports its own p50 and p99 for successful requests, per request class, not counting anything downstream. Reads and writes share a node's queue, so they share its wait, but each class adds its own service time: a database with 8 ms reads and 15 ms writes reports about 8 ms for reads and 15 ms for writes at low load, not one blend of the two (`src/engine/components/mixedQueue.ts`). The UI and the debrief need one end-to-end p50 and p99 per tick.

Percentiles do not add up. The p99 of a request that crosses three components is not the sum of their p99s, and the p99 of a mix of fast and slow requests is not the weighted average of their p99s. With a cache, for example, most reads stop at the cache and a few go on to the database. The end-to-end p99 depends on how big that slow group is, not just on how slow it is. The fluid model (ADR 0002) has no individual requests to measure, so the percentiles have to be put together from the per-component numbers.

## Decision

1. **Paths.** A path is a route from the entry node to the node where requests complete, per request class, e.g. "read: lb → app → cache" (a cache hit) and "read: lb → app → cache → db" (a miss). Classes are kept apart because a cache sends reads and writes along different routes. `src/engine/simulation/paths.ts`.
2. **Path weights.** Each path's weight is the completed rate it carried this tick. It is found by sending the flow through the graph in topological order:
   - At the entry there is one route: the entry itself.
   - A node's served traffic is split over the routes it arrived on, in proportion to the flow each route brought. A node treats every stream alike, the same assumption retries make about failures (ADR 0002 item 8).
   - Of each route's part, the share (served − forwarded) / served completes at the node, which gives the route's weight as a path ending there. The rest continues, split equally over the outgoing edges that carry that class, as in the step itself.
   - Each class is traced only over the edges that carry it (an edge may be limited with `classes`, e.g. reads only to a replica). A route carries the classes that every edge on it carries, so a route over a reads-only edge never gets a write share or lists a write path.
   - A node with no outgoing edges completes what it forwards as well, as the step itself counts it.
   - A node that serves a class although no flow of that class reached it this tick (it is draining a backlog) splits those completions equally over all the routes that reach it and carry that class, including routes that bring no flow. If no route to it carries that class, the completions get a route that starts at the node.
   - Retried flow is kept apart from first attempts, by attempt number (see item 3 and the consequences).

   The weights sum exactly to the tick's `completedRps`.
3. **Path latency.** A path's p50 is the sum of its nodes' p50s for its class, and its p99 is the sum of their p99s for its class. Flow that succeeded on retry k (k ≥ 1) is its own path, marked with `attempt: k`, and adds k × tickSeconds × 1000 ms to both its p50 and p99: each retry is sent one tick after the failure (ADR 0002 item 8).
4. **Fit.** Each path's latency is modelled as a shifted exponential `X = shift + Exp(rate)`, fitted exactly through its p50 and p99:
   - `rate = (ln 100 − ln 2) / (p99 − p50)`
   - `shift = p50 − ln 2 / rate`

   The shift stands for the fixed part of the latency and the exponential for the queueing tail. If p99 = p50, the path is a point mass. `src/engine/simulation/percentiles.ts`.
5. **Mixture.** The overall distribution is the mix of the path CDFs, weighted by path weight. The overall p50 and p99 are found by bisection with a fixed number of steps (64), so the result is deterministic. The search runs between the smallest and largest of the paths' own percentiles, which always contain the mix's percentile. A single path therefore gets back its own p50 and p99.
6. **New metrics.** `TickMetrics` gains `latency` (end-to-end, successful requests only), `paths` (each with its class, attempt and share of completed requests), `errorRate = failed / (completed + failed)` and an illustrative `monthlyCostUsd` (the sum of each node's cost). Per-node metrics keep one p50 and p99 for display: the class latencies averaged, weighted by what each class served. Below the timeout that equals the queue's own latency at the blended service time. End-to-end latency never uses this blend.

## Consequences

- **The p99 is conservative.** The slowest 1% at one node is rarely also the slowest 1% at the next, so summing p99s overstates the p99 of a path that crosses several queueing nodes. We accept this: it errs towards warning the player.
- **The fit is an assumption.** Real latency distributions are not shifted exponentials. The fit matches each path's p50 and p99 exactly, but the mix's percentiles depend on the shape in between. Results are most reliable when one path dominates, and approximate when several paths of similar weight have very different latencies.
- **The clamp case.** If p99 is more than about 6.6 × p50, the exact fit would need a negative shift (some latencies below 0). The shift is then clamped to 0 and the rate refitted through p99 alone (`rate = ln 100 / p99`). The fitted p99 stays exact, but the fit overstates the path's p50 (`p99 · ln 2 / ln 100` is above the real one), and its tail above the 0.99 level is shorter, so the mix's p99 is not guaranteed to be conservative. The effect on the mix is usually small. This happens when a path's tail is long compared with its median, e.g. a queue near saturation where most requests barely wait but the slowest wait a long time.
- **No successful requests.** When nothing completes, the latency is reported as 0 ms. It must be read together with the other metrics: `errorRate` is then 1, or 0 when nothing finished at all. That includes a total outage on an edge with retries, where every failure is waiting to be retried. `pendingRetryRps` shows those requests, and `completedRps` against `offeredRps` shows the outage.
- **Retries on paths.** A retry on edge `from → to` arrives straight at `to` (ADR 0002 item 8). It is counted on the routes through that edge, starting at the entry, split in the same proportions as `from`'s traffic this tick. It is listed as its own path, with `attempt: k` for the k-th retry, so the debrief can say "read: lb → app → db (retried)". Its latency is that of the successful attempt plus k ticks, the waits before the retries. If a route crosses two edges with retries, the attempts add up. The time the failed attempts themselves took (up to the timeout) is not added, so end-to-end latency still understates what retried requests see. This belongs on the assumptions page.
- **Per-class node latency.** Both classes wait in the same queue, which runs at the blended service time. A class's latency is that shared wait plus its own service time, capped at the timeout per class. So a cache in front of a database no longer changes the latency charged to read misses just by making the database's mix write-heavier, and writes show their own, slower tail with or without a cache.
- **Edge cases.** A first-attempt path with no traffic is still listed, at share 0, if it ends at a node with no outgoing edges, e.g. a database that is down. Retried paths are listed only when they carry traffic. A node that drains a queue while nothing of that class arrives splits its completions equally over all the routes that reach it and carry that class, even those that bring no flow. If no route to it carries that class (only possible for requests queued before an edge was changed), those completions get a route that starts at the node. A node cut off from the entry, e.g. by a removed edge, gets a route that starts at the node itself. A down cache is bypassed with latency 0, so it adds nothing to its paths.
- **Graph size.** The number of routes grows quickly in graphs with many diamonds (2^k routes from 2k nodes). So the route count, including retried variants, is capped by `MAX_ROUTES` in `engine/scenario/limits.ts`, which keeps a tick to at most a few hundred paths; see "Limits" in `docs/design/engine-interfaces.md`. The scenarios have a handful of nodes and stay far below the cap.
