# Retry storm (step 7): tasks

A scenario where a short slowdown triggers an outage that keeps going after its cause is gone, because retries keep the database busy with work nobody is waiting for (a metastable failure).

## Decisions

- **Wasted work is a setting, off by default.** Today timed-out work is free, as if every server dropped a request the moment its caller gave up. The database (and read replica) config gets `abandonedWorkShare` (0 to 0.9, default 0): how much of a timed-out request's service time the server still spends. 0 keeps the behaviour, and every number, of the existing scenarios. Whether a server skips abandoned requests is a real property of real systems (cancellation, deadline propagation), so it is also something a visitor can change.
- **The model.** Only the queue's overflow (ADR 0002 item 7.3) costs work. With capacity `κ·t` requests per tick, `Q` = backlog + admitted arrivals, horizon `H` and excess `E = Q − H`, when `E > κ·t`: `served = max(0, (κ·t − w·E) / (1 − w))` and `failed = E − served`, which solves `served + failed = E` and `served + w·failed = κ·t`. Otherwise nothing overflows and nothing changes. It is continuous at `E = κ·t`, and with `w = 0` it is today's formula. Goodput falls as load rises, and reaches 0 when `w·E ≥ κ·t`. Expired backlog and random timeouts stay free (a simplification to document).
- **Visible in the diagram.** A component may report `wastedShare`: the share of its capacity spent on abandoned requests, `min(1, w·failed / (κ·t))`. The database's capacity line shows it, e.g. "4 cores, 85% wasted".
- **The scenario.** Online shop, steady load at about 80% of the database's capacity, `app → db` with 3 retries, a database timeout of 1 s and `abandonedWorkShare` 0.3 (a partial outage, about 78% errors; with 0.5 nothing succeeds, and shedding 6 in 10 reads no longer ends the storm once the database is back at full speed). At tick 60 the database is slowed down for about 20 ticks, then is back at full speed, but the storm goes on to the end of the run if nobody acts.
- **New choices.** `stopRetries` ("Stop automatic retries") and `skipAbandonedRequests` ("Skip abandoned requests"). Also offered: shed browsing, stop shedding, upgrade database, add app server.

## Done when

1. The calibration snapshots of the three existing scenarios are unchanged.
2. With no choices, errors continue to the last tick although the database has been healthy since the slowdown ended. With 0 retries or with `abandonedWorkShare` 0 the same slowdown recovers by itself.
3. Shedding for a while and then stopping ends the storm for good; stopping retries and skipping abandoned requests each end it; adding app servers does not.
4. `typecheck`, `lint`, `test`, `build` and `e2e` pass, and the scenario picker fits four scenarios at 375, 800, 1024, 1280 and 1440 px.
5. ADR 0002, the assumptions page, `engine-interfaces.md`, README and CLAUDE.md match the code.

## Tasks

1. **Engine:** (done) wasted work in the queue model, config, metrics, docs.
2. **Scenario picker** (done) that fits four or more scenarios. Independent of 1.
3. **Choices and scenario:** (done) the two choices, the scenario file, intro, story and calibration tests, the diagram's capacity line.
4. **Verification, screenshots and docs.** (done)
