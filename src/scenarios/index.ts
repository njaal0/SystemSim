// The built-in scenarios, for the UI's scenario picker and intro panel.
//
// Each scenario is plain JSON data. The engine validates it when the UI sends
// it in a `load` command, so it is exported as `unknown`: nothing here trusts
// its shape. `id`, `title` and `summary` are copied out so a picker can list
// the scenarios without loading them. Every number in the files is
// illustrative.
//
// The intros are UI text, so they live here and not in the scenario files:
// the engine's scenario format stays about the simulation only.

import coldCache from "./cold-cache.json";
import growingPains from "./growing-pains.json";
import retryStorm from "./retry-storm.json";
import ticketRelease from "./ticket-release.json";

/**
 * Playback assumption (see docs/design/step-1-engine-tasks.md): the UI plays
 * scenarios at this many ticks per second by default. "A first-time visitor
 * sees something go wrong within about 60 seconds" is measured against it,
 * so 60 s is about 180 ticks.
 */
export const ASSUMED_TICKS_PER_SECOND = 3;

/**
 * The illustrative latency target for every scenario: an end-to-end p99 above this
 * is "too slow" for a visitor. Used by the scenario checks.
 */
export const LATENCY_TARGET_MS = 500;

/**
 * What a visitor reads before pressing play. Neutral and educational: it
 * says what to watch, never what to do. `watch` and `accuracy` are one
 * sentence each and always shown, with the scenario's one-line summary, so
 * even a phone's first screen says what happens and where to look; the rest
 * is under "Read more" (ScenarioIntro.tsx).
 */
export interface ScenarioIntro {
  /** The app and its architecture at the start. */
  readonly setting: string;
  /** What is about to happen to it. */
  readonly whatHappens: string;
  /** Where to look first, in one sentence. */
  readonly watch: string;
  /** More on reading the graphs and the event log. */
  readonly watchMore: string;
  /** What a tick stands for. */
  readonly timeScale: string;
  /** That the numbers are illustrative, in one sentence. */
  readonly accuracy: string;
}

export interface ScenarioEntry {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly intro: ScenarioIntro;
  /** The scenario file's contents, to send as `{ type: "load", scenario: data }`. */
  readonly data: unknown;
}

const INTROS: Readonly<Record<string, ScenarioIntro>> = {
  "cold-cache": {
    setting:
      "An online shop with 20,000 active users. Reads are “Browse products” and writes are “Place order”. " +
      "Requests go through a load balancer to six app servers, then to a cache, then to the database.",
    whatHappens:
      "The load is steady and high. The cache answers about 7 in 10 of the requests that reach it (8 in 10 product " +
      "reads; each order invalidates an entry), so the database only sees cache misses and orders, and it copes. " +
      "At about tick 60 (20 seconds at normal speed) the cache fails, and every read goes to the database. " +
      "At about tick 120 the cache comes back by itself, but empty, and has to warm up again. " +
      "There are several ways to respond: restart the cache, turn away some browsing (load shedding), add a " +
      "read replica, upgrade the database server or add an app server. Each has its own cost and side effects. " +
      "You can make a choice whenever it is offered, and the event log records when you made it.",
    watch: "When the cache fails, watch the database in the diagram and the latency and error graphs.",
    watchMore:
      "Product page views that the load balancer turns away count as errors on the error graph. " +
      "The event log says what happened and when.",
    timeScale: "One tick is one second of simulated traffic.",
    accuracy: "Capacities and prices are illustrative, not measured on a real system.",
  },
  "growing-pains": {
    setting:
      "An online shop at launch, with 1,000 active users. Reads are “Browse products” (9 in 10 requests) and " +
      "writes are “Place order”. Requests go through a load balancer to four app servers and one database.",
    whatHappens:
      "Over the run, traffic grows twentyfold, to 20,000 active users, and the database becomes the bottleneck. " +
      "There are several ways to respond, each with its own cost and side effects. You can make a choice " +
      "whenever it is offered, and the event log records when you made it.",
    watch:
      "Watch the database’s utilisation in the diagram, and the latency, errors and monthly cost in the graphs.",
    watchMore: "Compare how the utilisation, latency, errors and cost move after each choice.",
    timeScale:
      "Time is compressed: the 600 ticks stand for about 6 months, and each tick shows one second of traffic at " +
      "that point in the growth.",
    accuracy: "Capacities and prices are illustrative, not measured on a real system.",
  },
  "ticket-release": {
    setting:
      "A ticket shop with 2,000 active users on a normal day. Reads are “Browse events” (8 in 10 requests) and " +
      "writes are “Buy tickets”. Requests go through a load balancer to four app servers and one database.",
    whatHappens:
      "At tick 90 (30 seconds at normal speed) the sale opens and 30,000 users are active at once, fifteen times as " +
      "many. At tick 210 the sale is over and traffic is back to normal. The time of the sale is known, so you can " +
      "prepare before it opens or respond once it has. There are several ways to do either: add an app server " +
      "(more than once if you like), add a cache, add a read replica, upgrade the database server or turn away " +
      "some browsing (load shedding). Each has its own cost and side effects. You can make a choice whenever it is " +
      "offered, and the event log records when you made it.",
    watch:
      "When the sale opens, compare the utilisation of the app servers with that of the database in the diagram.",
    watchMore:
      "A part that is over 100% cannot keep up. When more than one is, the one that can handle the fewest requests a " +
      "second limits how many succeed. After each choice, look at whether the limit has " +
      "gone or only moved to another part. The monthly cost shows what the system costs to keep running after the sale.",
    timeScale: "One tick is one second of simulated traffic.",
    accuracy: "Capacities and prices are illustrative, not measured on a real system.",
  },
  "retry-storm": {
    setting:
      "An online shop with 16,000 active users. Reads are “Browse products” (8 in 10 requests) and writes are “Place " +
      "order”. Requests go through a load balancer to four app servers and one database. The app servers wait at most " +
      "1 second for the database. If a request fails, they send it again, up to three times. The database does not " +
      "know when they have stopped waiting, so it still spends some time on those requests.",
    whatHappens:
      "The load is steady, and the database is about 80% busy. At tick 60 (20 seconds at normal speed) a backup job " +
      "slows the database down to half speed. At tick 80 the job is done and the database is back at full speed. " +
      "There are several ways to respond: stop automatic retries, skip abandoned requests, turn away some browsing " +
      "(load shedding), upgrade the database server or add an app server. Each has its own cost and side effects. " +
      "You can make a choice whenever it is offered, and the event log records when you made it.",
    watch:
      "Watch the retries on the arrow into the database, and what happens to the errors when the database is back at " +
      "full speed.",
    watchMore:
      "The number of users never changes, so anything above the first attempts on that arrow is retries. While the " +
      "database spends time on requests that had already timed out, its box says how much of its capacity that takes. " +
      "Product page views that the load balancer turns away count as errors on the error graph.",
    timeScale: "One tick is one second of simulated traffic.",
    accuracy: "Capacities and prices are illustrative, not measured on a real system.",
  },
};

function introFor(id: string): ScenarioIntro {
  const intro = INTROS[id];
  if (intro === undefined) throw new Error(`no intro for scenario ${id}`);
  return intro;
}

/**
 * Cold cache comes first: it goes wrong fastest, so it suits a first-time
 * visitor best.
 */
export const scenarios: readonly ScenarioEntry[] = [coldCache, growingPains, ticketRelease, retryStorm].map((scenario) => ({
  id: scenario.id,
  title: scenario.title,
  summary: scenario.summary,
  intro: introFor(scenario.id),
  data: scenario,
}));

/** The scenario with this id, e.g. from a deep link, or undefined. */
export function getScenario(id: string): ScenarioEntry | undefined {
  return scenarios.find((scenario) => scenario.id === id);
}
