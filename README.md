# SystemSim

*See how software systems behave under load, failure and growth.*

A browser-based simulator: pick a scenario, watch an online shop's architecture under load, and see what happens to latency, errors, throughput and cost. It is a pure simulator, not a game, and every capacity and price in it is illustrative.

The live site, screenshots and a full write-up of the design come with build step 5. Until then:

```sh
npm ci
npm run dev        # open the printed URL
npm test
```

Architecture, decisions and status: [CLAUDE.md](CLAUDE.md) and [docs/adr](docs/adr).
