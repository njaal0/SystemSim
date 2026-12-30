# ADR 0002: Flow-based, deterministic simulation engine

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

SystemSim must show up to about a million users in a browser, in real time, and give the same result for the same inputs. Simulating each request (discrete-event simulation) would be the most faithful approach. But it is costly at high load, needs randomness, and gives noisy graphs that make cause and effect harder to see.

## Decision

The engine is a **fluid (flow) model** that advances in fixed time steps called ticks.

1. **Rates, not requests.** Each tick, every component receives an arrival rate in requests per second for each request class (`read` and `write`). It serves what its capacity allows and passes rates on to the components after it, splitting each class equally over the outgoing edges that carry it.
2. **Graph evaluation.** The architecture is a directed acyclic graph. Within a tick, nodes are evaluated in topological order. Feedback, such as a retry of a failed request, takes effect **in the next tick** (item 8). This keeps each tick acyclic and order-independent.
3. **Capacity.** `capacity = servers / meanServiceTime`. The mean service time is weighted by the read/write mix at that component. Both classes share that queue, so they wait the same; each class then adds its own service time, so reads and writes report different latencies (ADR 0004).
4. **Latency below capacity.** The M/M/c model (Erlang C) gives the probability that a request has to wait and the distribution of that wait. Percentiles of the wait come straight from it. M/M/c is a standard textbook model, and it gives the sharp rise in latency near full utilisation.
5. **At or above capacity.** A backlog builds up: `backlog += (arrivals − capacity) × tickSeconds`, never going below 0. The wait caused by the backlog is `backlog / capacity`.
6. **No jump between the two models.** The steady-state formula is evaluated with utilisation capped at `ρmax = 0.98`, and the backlog wait is added on top. The backlog is 0 at the moment the cap is first reached, so latency is continuous. A test enforces this.
7. **Timeouts.** With timeout `T` and service time `S`, the backlog can hold at most `H = capacity × (T − S)` requests that can still finish in time. Each tick:
   1. **Expired backlog.** Anything in the backlog beyond `H` has already timed out. It fails and leaves the queue.
   2. **Random timeouts.** A share `f` of arrivals waits longer than `T − S` according to the M/M/c wait distribution. Requests that time out never occupy a server, so the distribution is evaluated at the load actually carried, `λ × (1 − f)`, not at the offered load `λ`. `f` is the unique solution of this equation, found with a fixed number of bisection steps, so the result is deterministic. Evaluating it at the offered load instead makes goodput fall as load rises, and a test guards against that. The backlog wait is left out of this step, which keeps the backlog from swinging between ticks. As a result, timeouts are slightly understated while a backlog exists but is still below `H`.
   3. **Overflow.** The remaining arrivals go through the backlog step. Any part that would push the backlog past `H` times out instead. In a sustained overload the backlog settles at `H`, the component serves its full capacity, and the rest fails.
   4. **Wasted work (optional).** By default a request that times out costs the server nothing, as if the server dropped it the moment its caller gave up. Many real servers do not: nobody tells them, so they finish work whose answer is thrown away. The database's `abandonedWorkShare` `w` (0 to 0.9, default 0; a read replica has it too) is how much of a request's service time an overflowing request still uses. With `K = capacity × tickSeconds` and `E` the requests that do not fit within `H` and so must leave the queue this tick, `served + failed = E` and `served + w × failed = K`, so when `E > K`:

      `served = max(0, (K − w × E) / (1 − w))`, `failed = E − served`

      Goodput now falls as load rises, and is 0 once `w × E ≥ K`. That makes a **retry storm** (a metastable failure) possible: a short slowdown causes failures, their retries keep `E` high, and the database stays busy with abandoned requests after it is back at full speed. It needs enough retries and a timeout that is short compared with the retry wave. With a long timeout, `H` grows so much when the capacity returns that the queue takes in every retry; nothing fails in that tick, so nothing is retried and the storm ends. Tests in `src/engine/simulation/step.test.ts` show both. The share of capacity wasted is reported as `wastedShare`.

   Every step is continuous in its inputs, so the outputs have no jumps. Timed-out requests become errors.

   A component with **zero capacity** (down, or no servers) fails fast: all arrivals and the old backlog fail, and the backlog resets to 0. Latency percentiles describe successful requests only.
8. **Retries.** An edge `from → to` may have `retries` (0–5): the number of extra attempts `from` makes when `to` fails a request. Traffic on the edge is tracked by attempt number. Failures of attempt *i* are sent again, as attempt *i + 1*, if *i* < `retries`. A retry is sent in the tick **after the failure is detected**, which for a request that waited in a queue is later than one tick after it was first sent. There is no retry probability, backoff or jitter in the first version. An edge limited to some request classes (`classes`, see `docs/design/engine-interfaces.md`) carries, and so retries, only those classes.
   - **Where retries go.** A retry goes straight to `to`. It does not pass through `from` again, so `from`'s own servers never see the retry load.
   - **Which failures trigger them.** Retries on an edge react only to failures at that edge's `to` node. A failure further downstream does not travel back upstream, because the upstream node has already counted the request as served and forwarded it. So layered retry multiplication (3 retries at each of two hops giving 3 × 3 attempts) is not modelled.
   - **Who failed.** A component reports only how much failed per class, not which stream it came from. A node is assumed to fail the same share of every stream that reaches it: share = failed ÷ this tick's arrivals, per class. The share is not capped at 1. It goes above 1 when queued requests fail as well, such as when a backlog expires or a node goes down with a queue. Those requests came from the same streams, so a stream may get more retries than it delivered this tick. Conservation still holds, because the retries scheduled are at most share × arrivals = failed. When nothing of a class arrived in a tick, the share is 0 and all of that class's failures are user-facing.
   - Failures that are not retried (the last attempt, or edges without retries) are **user-facing failures**.
9. **End-to-end percentiles.** Percentiles do not add up across components, so end-to-end latency is built from the paths requests take through the graph. See [ADR 0004](0004-end-to-end-latency.md). This approximation is listed on the assumptions page.
10. **Determinism.** The engine has no hidden state, no `Math.random` and no clock. Lint rules ban both inside `src/engine`. If randomness is needed later, it comes from a seeded PRNG whose state is part of the simulation state.
11. **Time scale.** One tick is one simulated second of traffic. Scenarios that cover longer periods, such as growth over months, compress calendar time and say so in the UI.

## Consequences

- One step costs roughly O(nodes + edges), whatever the user count, so a million users costs no more than a thousand.
- Results are averages. Rare events and tail effects of individual requests are approximated, not simulated. The assumptions page has to say this.
- Known simplifications to list on the assumptions page:
  - An app server does not hold a thread while it waits for the database. Thread-pool exhaustion caused by a slow downstream component is not modelled in the first version.
  - Arrivals are treated as Poisson for the queueing formula.
  - Every server in a group is identical, and load balancing is perfect.
  - Moving a request between components, and to and from the visitor, takes no time: end-to-end latency is the time spent at components only.
  - Waits assume exponential service times (M/M/c), but latency adds the mean service time as if it were fixed. This understates the spread of latency, most at low load.
  - Timeouts are slightly understated while a backlog is building but has not yet reached its limit (item 7).
  - Timed-out work is free by default: a server spends no time on a request whose caller has given up, so retries add load and delay recovery but never reduce goodput. Only a database or read replica can be set to waste work on such requests (`abandonedWorkShare`, item 7), which makes a retry storm (metastable failure) possible. Even then only the overflow costs work: requests that expire in the backlog or time out at random stay free, which understates the waste.
  - Retries go straight to the failing node and react only to failures at that node, so layered retry multiplication across several hops is not modelled (item 8).
  - Every failure on an edge with retries is retried, until the edge's retries run out, in the tick after it is detected: one second later, with no backoff or jitter (item 8).
  - Choices take effect on the tick they are made: no provisioning delay, index build time or database failover. A new cache still starts cold. A delayed or disruptive upgrade is a planned follow-up.
  - A read replica does no work to apply the primary's writes, and its numbers have no replication lag (the lag is a written note on the choice).
  - Cache invalidation scales with the share of writes, not their rate. So turning away reads (load shedding) lowers the hit rate of the reads that remain: in Cold cache after recovery, from 0.81 to about 0.70 per read, and the diagram's answered share from 0.73 to 0.55. In reality the remaining reads would not miss more often.
  - A cache warms up at a fixed rate with time (`warmupSeconds`), whatever the traffic it sees. A down cache is bypassed at no cost: requests pass it with no added time and no failures, as if the app fell back to the database at once.
  - Visitors turned away by load shedding never come back later.
  - Requests never compete for the same data: no row locks and no contention. In Ticket release, thousands of purchases of the same few seats cost the database no more than purchases of different ones.
  - A node splits each request class equally over the edges that carry it, whatever the capacity behind them (a replica gets as many reads as the database, however big each is).
  - In a scenario that compresses time (item 11), such as Growing pains, each tick shows one second of traffic at that point in the growth, but backlogs and cache warm-up carry over between ticks as if they were consecutive seconds.
  - A cache's configured hit rate is a best case: writes invalidate entries, so it answers less, and the diagram shows the measured share.
- Individual-request simulation stays under "wait until there is a real need".
