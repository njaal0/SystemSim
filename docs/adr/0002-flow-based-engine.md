# ADR 0002: Flow-based, deterministic simulation engine

- **Status:** Accepted
- **Date:** 2026-12-26

## Context

SystemSim must show up to about a million users in a browser, in real time, and give the same result for the same inputs. Simulating each request (discrete-event simulation) would be the most faithful approach. But it is costly at high load, needs randomness, and gives noisy graphs that make cause and effect harder to see.

## Decision

The engine is a **fluid (flow) model** that advances in fixed time steps called ticks.

1. **Rates, not requests.** Each tick, every component receives an arrival rate in requests per second for each request class (`read` and `write`). It serves what its capacity allows and passes rates on to the components after it.
2. **Graph evaluation.** The architecture is a directed acyclic graph. Within a tick, nodes are evaluated in topological order. Feedback, such as retries, reaches the caller **in the next tick**. This keeps each tick acyclic and order-independent.
3. **Capacity.** `capacity = servers / meanServiceTime`. The mean service time is weighted by the read/write mix at that component.
4. **Latency below capacity.** The M/M/c model (Erlang C) gives the probability that a request has to wait and the distribution of that wait. Percentiles of the wait come straight from it. M/M/c is a standard textbook model, and it gives the sharp rise in latency near full utilisation.
5. **At or above capacity.** A backlog builds up: `backlog += (arrivals − capacity) × tickSeconds`, never going below 0. The wait caused by the backlog is `backlog / capacity`.
6. **No jump between the two models.** The steady-state formula is evaluated with utilisation capped at `ρmax = 0.98`, and the backlog wait is added on top. The backlog is 0 at the moment the cap is first reached, so latency is continuous. A test enforces this.
7. **Timeouts.** The fraction of requests whose wait exceeds the timeout comes from the M/M/c wait distribution, or is 100% when the backlog wait alone exceeds it. Timed-out requests become errors and leave the queue.
8. **Retries.** A caller with a retry policy adds `failed × retryProbability` to its own arrivals in the next tick, up to its maximum number of attempts.
9. **End-to-end percentiles.** Percentiles do not add up across components. Each request takes a path through the graph, such as "read, cache hit" or "read, cache miss, database". For each path, p50 and p99 are the sums of the component p50s and p99s. Summing p99s overestimates, and we accept that as a deliberately conservative choice. The overall distribution is the mix of paths weighted by traffic share. Each path is modelled as a shifted exponential fitted to its p50 and p99, and the overall percentile is found by bisection on the mixed distribution. This approximation is listed on the assumptions page.
10. **Determinism.** The engine has no hidden state, no `Math.random` and no clock. Lint rules ban both inside `src/engine`. If randomness is needed later, it comes from a seeded PRNG whose state is part of the simulation state.
11. **Time scale.** One tick is one simulated second of traffic. Scenarios that cover longer periods, such as growth over months, compress calendar time and say so in the UI.

## Consequences

- One step costs roughly O(nodes + edges), whatever the user count, so a million users costs no more than a thousand.
- Results are averages. Rare events and tail effects of individual requests are approximated, not simulated. The assumptions page has to say this.
- Known simplifications to list on the assumptions page:
  - An app server does not hold a thread while it waits for the database. Thread-pool exhaustion caused by a slow downstream component is not modelled in the first version.
  - Arrivals are treated as Poisson for the queueing formula.
  - Every server in a group is identical, and load balancing is perfect.
- Individual-request simulation stays under "wait until there is a real need".
