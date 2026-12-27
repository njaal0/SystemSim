# Build step 4: Cold cache in the UI

Goal: in Cold cache, the visitor has several realistic ways to respond to the cache outage, and each one helps in a different way, at a different price. The engine's numbers decide the outcomes; the scenario is not tuned to make any choice look good. Growing pains gets the read replica too.

It stays a simulator, not a game: the choices show consequences, never a score.

Every task ends with `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` passing.

## Decisions (agreed with Njål)

- **A read replica is its own node.** Edges can be limited to request classes (`classes: ["read"]`). A node splits each class equally over the outgoing edges that carry it. So a replica edge that carries reads spreads reads over the database and the replica, while orders still go only to the database.
- **The crashed cache still comes back on its own at tick 120**, empty. "Restart the cache" brings it back sooner, still empty.
- **Upgrading the database upgrades each read replica too**, and an index reaches the replicas, so a replica never becomes a bottleneck that no choice can fix.
- **Load shedding turns away part of the browsing and lets every order through.** It can be switched off again.

## Done when

- Edges can carry only some request classes. Routing, end-to-end paths, retries and edge metrics follow the classes. Every node with outgoing edges has at least one for each class; anything else is rejected at load time and on every change. Putting a node on an edge limited to some classes is rejected (the new node would have no edge for the other class).
- Cold cache offers: restart the cache, add a read replica, shed browsing (and stop shedding), upgrade the database, add an app server.
- Engine story tests for Cold cache, during the outage:
  - with no choice, the database is overloaded;
  - restarting the cache early gives fewer failures than doing nothing, but the database stays overloaded for a while after the restart, while the cache warms;
  - upgrading the database keeps it below 100%, at a higher monthly cost;
  - a read replica added by the start of the outage takes away most of the overload, with no failures during the outage (added later, some requests still fail), at a higher monthly cost, but the database stays just above 100% (about 102%): every order still goes to it, and orders alone use more than half of it. A replica helps reads, not writes;
  - shedding browsing keeps the database below 100% at no extra cost, with no failures at the database and no failed orders. It turns away more requests in total than doing nothing loses to timeouts. (The engine does not model retry storms, which is what makes shedding pay off in many real outages; see the follow-ups.) The load balancer keeps turning away browsing after the cache has recovered, until shedding is stopped;
  - adding an app server does not help.
- In Growing pains, a read replica brings the database below 100% for a while, until growth overtakes it. A cache added after a replica sits in front of both databases.
- When an incident changes nothing (the cache was already restarted), the event log says so instead of repeating the incident as if it happened.
- The diagram shows a replica as its own box, which edges carry only reads, and shedding on the load balancer.
- The Cold cache intro mentions that there are several ways to respond, without saying which is best. App-level story tests play Cold cache through the page.

## Tasks

| # | Task | Acceptance criteria |
|---|---|---|
| 1 | **Per-class edge routing (engine core).** Optional `classes` on edges (non-empty, no duplicates). `step` splits each class over the edges that carry it; `paths.ts` traces each class over its own edges. A new `addEdge` operation. `insertNode` on an edge limited to some classes is rejected with a clear message. A graph check rejects a node with outgoing edges that has no edge for some class. ADR 0004 and `engine-interfaces.md` updated. | Unit tests for routing, paths, retries, edge metrics, conservation, `addEdge`, `insertNode` and the graph check. Existing scenarios give the same numbers (calibration tests unchanged). |
| 2 | **Read replica.** A `readReplica` component type (reuses the database's queue; label "Read replica"; no write-apply cost and no lag, both listed as assumptions). An `addReadReplica` choice: a replica as big as the database, with a reads-only edge from the database's upstream node, copying that edge's retries. `addCache` after a replica puts the cache in front of both. In both scenarios' choices. | Component and choice tests; Growing pains and Cold cache story tests as listed above. |
| 3 | **Shedding, restart and no-op incidents.** The load balancer gets `shedReadShare` (0–1): that share of reads fails at once, with no latency. Choices `shedBrowsing` and `stopShedding`. A `restartCache` choice, available while a cache is down and has lost its contents, warmth 0 (not in the crash tick itself). An incident whose operations change nothing is reported as having no effect. Cold cache's choices and story tests. | Component, choice and event tests; the Cold cache story tests listed above; calibration updated. |
| 4 | **UI.** Diagram: the replica as its own box, a "reads only" note on such edges, shedding on the load balancer's capacity line. Event log wording for a no-op incident. Cold cache intro. App-level story tests for Cold cache. | Component tests and App tests through the real engine. |
| 5 | **Docs.** CLAUDE.md (scenarios, status, follow-ups), ADRs. | CLAUDE.md matches the code. |

**Order:** 1, then 2, then 3 (both touch the choices registry and the scenario files), then 4, then 5.

**Not in step 4:** provisioning delays for choices (still a follow-up), undoing choices other than stopping shedding, the debrief.
