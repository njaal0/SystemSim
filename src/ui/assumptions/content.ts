// The assumptions page's text: what the numbers are, what they are not, and
// every known simplification of the model, in plain English for a curious
// visitor rather than an engineer.
//
// Each entry names the document it comes from (`source`) and quotes a short
// phrase from it (`sourcePhrase`), word for word. content.test.ts checks that
// every phrase is really there, so an entry whose source has been reworded
// fails until it is reviewed. It also guarantees coverage: each
// simplification in ADR 0002's list needs exactly one entry on the page, and
// each named consequence in ADR 0004 must be marked as covered or not
// relevant to visitors. The tests cannot check that an entry says the same
// thing as its source: that is for review.

export type AssumptionSource = "ADR 0002" | "ADR 0004" | "CLAUDE.md";

export interface Assumption {
  /** Unique across the page; the entry's element id is `assumption-<id>`. */
  readonly id: string;
  readonly heading: string;
  /** A sentence or two for a non-expert. */
  readonly text: string;
  readonly source: AssumptionSource;
  /** A phrase copied word for word from the source, so a test can find it there. */
  readonly sourcePhrase: string;
}

/** How each source is named to visitors, who may not know what CLAUDE.md is. */
export const SOURCE_LABELS: Readonly<Record<AssumptionSource, string>> = {
  "ADR 0002": "ADR 0002",
  "ADR 0004": "ADR 0004",
  "CLAUDE.md": "Project notes (CLAUDE.md)",
};

interface AssumptionSection {
  readonly id: string;
  readonly heading: string;
  readonly entries: readonly Assumption[];
}

export const ASSUMPTIONS_INTRO =
  "SystemSim is a simplified model. It shows how a system behaves under load and failure, and why, " +
  "but its numbers are not measurements. This page lists what the model assumes and what it leaves out. " +
  "The model knows only two kinds of request: reads (such as \"Browse products\") and writes (such as \"Place order\"). " +
  "Each entry names where it is written down in the source code: an architecture decision record (ADR) " +
  "or the project notes.";

export const ASSUMPTION_SECTIONS: readonly AssumptionSection[] = [
  {
    id: "what-the-numbers-are",
    heading: "What the numbers are",
    entries: [
      {
        id: "illustrative",
        heading: "Capacities and prices are illustrative",
        text:
          "How fast each server is and what it costs were chosen to show the behaviour clearly. " +
          "They were not measured on a real system or taken from a price list.",
        source: "CLAUDE.md",
        sourcePhrase: "Capacities and prices are illustrative unless they have a source.",
      },
      {
        id: "one-tick",
        heading: "One tick is one second of traffic",
        text:
          "The simulation moves in steps called ticks. Each tick works out one second of traffic. " +
          "At normal speed the page runs three ticks a second, so time passes faster than in real life.",
        source: "ADR 0002",
        sourcePhrase: "One tick is one simulated second of traffic.",
      },
      {
        id: "compressed-time",
        heading: "Growing pains compresses time",
        text:
          "Its 600 ticks stand for about six months of growth. Each tick shows one second of traffic at " +
          "that point in the growth, so counts such as failed requests cover those 600 seconds, not six months.",
        source: "ADR 0002",
        sourcePhrase: "compress calendar time and say so in the UI",
      },
      {
        id: "averages",
        heading: "Traffic is a flow, not individual requests",
        text:
          "The model works with rates, such as 2,000 requests a second, rather than following each request. " +
          "Its results are averages, so rare events and the experience of one unlucky visitor are estimated, " +
          "not simulated.",
        source: "ADR 0002",
        sourcePhrase: "Results are averages.",
      },
      {
        id: "deterministic",
        heading: "No randomness",
        text:
          "There are no dice in the model. The same scenario and the same choices, made at the same ticks, " +
          "always give exactly the same numbers.",
        source: "ADR 0002",
        sourcePhrase: "The engine has no hidden state, no `Math.random` and no clock.",
      },
    ],
  },
  {
    id: "what-the-numbers-are-not",
    heading: "What the numbers are not",
    entries: [
      {
        id: "not-a-benchmark",
        heading: "Not a benchmark",
        text:
          "The numbers say nothing about how fast a real load balancer, cache or database product is. " +
          "Real systems vary far more than this model does.",
        source: "CLAUDE.md",
        sourcePhrase: "Capacities and prices are illustrative unless they have a source.",
      },
      {
        id: "not-a-capacity-plan",
        heading: "Not a capacity plan",
        text:
          "Do not use it to decide how many servers a real system needs. It shows trade-offs and why they " +
          "happen, not the size of a real deployment.",
        source: "CLAUDE.md",
        sourcePhrase: "It is **educational**.",
      },
      {
        id: "no-real-prices",
        heading: "No real provider prices",
        text:
          "The monthly cost is there to compare choices with each other. It is not taken from any cloud " +
          "provider's price list.",
        source: "CLAUDE.md",
        sourcePhrase: "Capacities and prices are illustrative unless they have a source.",
      },
      {
        id: "written-notes",
        heading: "Some effects are notes, not numbers",
        text:
          "Some side effects of a choice, such as stale data or more to operate, cannot be measured honestly " +
          "by the model. They are written as notes next to the choice instead of being given a made-up number.",
        source: "CLAUDE.md",
        sourcePhrase: "Effects the engine cannot measure honestly (stale data, operational complexity) are shown as written notes",
      },
    ],
  },
  {
    id: "servers-and-queues",
    heading: "Servers and queues",
    entries: [
      {
        id: "no-thread-pools",
        heading: "App servers do not get stuck waiting",
        text:
          "In real systems an app server can run out of workers while it waits for a slow database. " +
          "Here it never does, so a slow database does not slow the app servers down as well.",
        source: "ADR 0002",
        sourcePhrase: "Thread-pool exhaustion caused by a slow downstream component is not modelled",
      },
      {
        id: "poisson-arrivals",
        heading: "Requests arrive independently",
        text:
          "The queueing maths assumes requests arrive independently of each other. Real traffic often comes " +
          "in bursts, which makes queues longer than shown.",
        source: "ADR 0002",
        sourcePhrase: "Arrivals are treated as Poisson for the queueing formula.",
      },
      {
        id: "identical-servers",
        heading: "Identical servers, perfect load balancing",
        text:
          "Every server in a group is the same size, and the load balancer spreads requests perfectly evenly. " +
          "In reality one busy or slow server can drag the group down.",
        source: "ADR 0002",
        sourcePhrase: "Every server in a group is identical, and load balancing is perfect.",
      },
      {
        id: "latency-spread",
        heading: "Latency varies less than it would",
        text:
          "The time a server takes to handle a request is treated as the same for every request of the same " +
          "kind, apart from " +
          "waiting in the queue. So the gap between typical and slow requests is smaller than in real life, " +
          "most of all when load is low.",
        source: "ADR 0002",
        sourcePhrase: "This understates the spread of latency, most at low load.",
      },
      {
        id: "no-network-time",
        heading: "The network takes no time",
        text:
          "Moving a request from one component to the next, and to and from the visitor, is instant. " +
          "The latency shown is only the time spent at the components themselves.",
        source: "ADR 0002",
        sourcePhrase: "Moving a request between components, and to and from the visitor, takes no time",
      },
      {
        id: "equal-split",
        heading: "Traffic is split equally between routes",
        text:
          "When a component can send requests to more than one place, it sends each kind equally to all of " +
          "them, whatever their size. For example, a read replica gets as many reads as the database.",
        source: "ADR 0002",
        sourcePhrase: "A node splits each request class equally over the edges that carry it",
      },
    ],
  },
  {
    id: "timeouts-and-retries",
    heading: "Timeouts and retries",
    entries: [
      {
        id: "timeouts-understated",
        heading: "Timeouts are slightly too few while a queue builds",
        text:
          "While a queue has built up but not yet reached its limit, a few requests that would really have " +
          "timed out are counted as succeeding.",
        source: "ADR 0002",
        sourcePhrase: "Timeouts are slightly understated while a backlog is building",
      },
      {
        id: "free-timeouts",
        heading: "Work for a request that timed out is free by default",
        text:
          "Normally a server here wastes no time on a request whose caller has given up. A scenario can make its " +
          "database waste some, and then retries can keep it down by themselves (a retry storm). Even then, only " +
          "requests that do not fit in the queue cost work, so the waste is understated.",
        source: "ADR 0002",
        sourcePhrase: "Timed-out work is free by default",
      },
      {
        id: "single-hop-retries",
        heading: "Retries do not multiply across layers",
        text:
          "A retry goes straight to the component that failed and reacts only to failures there. In real " +
          "systems, retries at several layers can multiply each other, and that is not shown.",
        source: "ADR 0002",
        sourcePhrase: "layered retry multiplication across several hops is not modelled",
      },
      {
        id: "retry-timing",
        heading: "Every retry waits exactly one second",
        text:
          "A failed request that may be retried is always retried, one second after the failure is noticed. " +
          "Real clients often wait longer each time and add a random delay, so their retries arrive more spread out.",
        source: "ADR 0002",
        sourcePhrase: "in the tick after it is detected: one second later, with no backoff or jitter",
      },
    ],
  },
  {
    id: "choices-and-components",
    heading: "Choices and components",
    entries: [
      {
        id: "instant-choices",
        heading: "Choices take effect at once",
        text:
          "An upgrade, a new server or an index works straight away, with no time to set it up and no " +
          "disruption while it happens. A new cache still starts empty.",
        source: "ADR 0002",
        sourcePhrase: "Choices take effect on the tick they are made",
      },
      {
        id: "replica-for-free",
        heading: "A read replica keeps up for free",
        text:
          "A real replica spends effort copying every order from the database and runs a little behind. " +
          "Here it does no copying work and is never behind; the delay is only mentioned in the choice's notes.",
        source: "ADR 0002",
        sourcePhrase: "A read replica does no work to apply the primary's writes",
      },
      {
        id: "cache-invalidation",
        heading: "Cache misses follow the share of orders",
        text:
          "Orders make cached pages out of date, and the model ties this to the share of requests that are " +
          "orders. So turning away some browsing makes the cache answer a smaller share of the remaining reads, " +
          "which a real cache would not do.",
        source: "ADR 0002",
        sourcePhrase: "Cache invalidation scales with the share of writes, not their rate.",
      },
      {
        id: "cache-warm-up",
        heading: "A cache warms up with time alone",
        text:
          "An empty cache fills at a fixed pace, however much traffic it sees. When it is down, requests " +
          "skip it and go to the database with no extra delay and no errors.",
        source: "ADR 0002",
        sourcePhrase: "A cache warms up at a fixed rate with time (`warmupSeconds`), whatever the traffic it sees.",
      },
      {
        id: "shed-visitors-gone",
        heading: "Turned-away visitors do not come back",
        text:
          "When the load balancer turns away some browsing, those visitors leave for good. Real visitors " +
          "often try again a little later.",
        source: "ADR 0002",
        sourcePhrase: "Visitors turned away by load shedding never come back later.",
      },
      {
        id: "no-contention",
        heading: "Buyers never compete for the same seat",
        text:
          "In a real ticket sale, many people try to buy the same few seats, and the database makes them wait for " +
          "each other. Here every purchase costs the same, so a real sale would be harder on the database.",
        source: "ADR 0002",
        sourcePhrase: "Requests never compete for the same data: no row locks and no contention.",
      },
    ],
  },
  {
    id: "latency",
    heading: "How latency is worked out",
    entries: [
      {
        id: "latency-from-routes",
        heading: "End-to-end latency is pieced together",
        text:
          "The model has no single requests to time, so it estimates the latency a visitor sees from each " +
          "component's own numbers and the routes requests take, such as through the cache or on to the database.",
        source: "ADR 0004",
        sourcePhrase: "the percentiles have to be put together from the per-component numbers",
      },
      {
        id: "p99-conservative",
        heading: "The slowest requests are usually shown a bit slower",
        text:
          "The p99 is the time within which 99 in 100 requests finish. The model adds up the slowest 1% at " +
          "every step of a route, but a real request is rarely among the slowest everywhere, so the p99 " +
          "shown usually errs on the high side, except for routes with a very long tail (below).",
        source: "ADR 0004",
        sourcePhrase: "The p99 is conservative.",
      },
      {
        id: "assumed-shape",
        heading: "The shape of the latency is assumed",
        text:
          "Between the typical and the slow requests, the model assumes a simple standard shape. The numbers " +
          "are most reliable when most requests take the same route, and rougher when routes of very " +
          "different speed are about as common.",
        source: "ADR 0004",
        sourcePhrase: "The fit is an assumption.",
      },
      {
        id: "clamp-case",
        heading: "Routes with a very long tail",
        text:
          "When a route's slowest requests take many times longer than its typical ones, the assumed shape " +
          "cannot match both. The model keeps the route's p99 exact, so the typical latency can be shown too high, " +
          "and the p99 shown is then not sure to be on the high side.",
        source: "ADR 0004",
        sourcePhrase: "so the mix's p99 is not guaranteed to be conservative",
      },
      {
        id: "retry-time",
        heading: "Failed attempts add no time",
        text:
          "A request that succeeds on a retry is charged one second before each retry, but nothing for its " +
          "failed attempts. Real clients may retry sooner, or only after a failed attempt has waited for its " +
          "timeout, so a retried request can really be faster or slower than shown.",
        source: "ADR 0004",
        sourcePhrase: "The time the failed attempts themselves took (up to the timeout) is not added",
      },
      {
        id: "successful-only",
        heading: "Latency counts only requests that succeed",
        text:
          "Failed requests have no latency. When nothing gets through at all, there is no latency to show, " +
          "so the latency graph has a gap: read it together with the errors.",
        source: "ADR 0004",
        sourcePhrase: "When nothing completes, the latency is reported as 0 ms.",
      },
    ],
  },
  {
    id: "scenario-notes",
    heading: "Notes on the scenarios",
    entries: [
      {
        id: "growth-carry-over",
        heading: "Growing pains: queues carry over between samples",
        text:
          "Each tick is a second of traffic at a different point in the six months, but queues and a " +
          "warming cache carry over from one tick to the next as if the seconds came one after another.",
        source: "ADR 0002",
        sourcePhrase: "backlogs and cache warm-up carry over between ticks as if they were consecutive seconds",
      },
      {
        id: "cache-hit-rate",
        heading: "A cache's hit rate is a best case",
        text:
          "Each cache has a share of reads it could answer at best. Orders make some cached pages out of date, " +
          "so it answers less than that. The diagram shows the share it really answered.",
        source: "ADR 0002",
        sourcePhrase: "A cache's configured hit rate is a best case",
      },
    ],
  },
];
