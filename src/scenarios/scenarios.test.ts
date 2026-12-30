// Headless check of the built-in scenarios (step 1, task 10).
//
// Each scenario is driven through `handle()`, exactly as the UI will drive it
// (see scenarioRuns.ts). The tests here are relational: they assert the
// stories the scenarios are meant to tell, so a change to the data or the
// engine that breaks a story fails here. The exact numbers are recorded in
// scenarios.calibration.test.ts, which is expected to change when tuning.
// All numbers are illustrative (see the scenario files).

import { describe, expect, it } from "vitest";

import { handle, type TickMetrics } from "../engine";
import coldCache from "./cold-cache.json";
import growingPains from "./growing-pains.json";
import retryStorm from "./retry-storm.json";
import ticketRelease from "./ticket-release.json";
import { ASSUMED_TICKS_PER_SECOND, getScenario, LATENCY_TARGET_MS, scenarios } from "./index.ts";
import { at, db, firstTick, looksWrong, outcome, run, runSchedule, type Outcome } from "./scenarioRuns.ts";

/** "Something goes wrong within about 60 seconds" of playback, in ticks. */
const FIRST_VISIT_TICKS = 60 * ASSUMED_TICKS_PER_SECOND;

describe("playback assumption", () => {
  // The "goes wrong within 60 s" checks are only as strict as this speed.
  // Raising it loosens them, so changing it should be a deliberate decision
  // (docs/design/step-1-engine-tasks.md, "Playback assumption").
  it("is 3 ticks per second with a 500 ms latency target", () => {
    expect(ASSUMED_TICKS_PER_SECOND).toBe(3);
    expect(LATENCY_TARGET_MS).toBe(500);
  });
});

/** Errors at or below this are treated as none (floating point leaves e.g. 9.6e-33). */
const NO_ERRORS = 1e-9;

/** The two measures of how a run looked to visitors. */
const MEASURES = ["ticksP99OverTarget", "meanErrorRate"] as const;

/**
 * Asserts that `ranked` (best first) gets strictly worse on `measure`, by at
 * least `minRatio` between neighbours.
 */
function expectClearRanking(ranked: readonly Outcome[], measure: keyof Outcome, minRatio: number): void {
  for (let i = 1; i < ranked.length; i++) {
    const better = ranked[i - 1]![measure];
    const worse = ranked[i]![measure];
    expect(worse).toBeGreaterThan(0);
    expect(worse).toBeGreaterThanOrEqual(minRatio * better);
  }
}

describe("scenario list", () => {
  it("lists Cold cache first (it goes wrong fastest), then Growing pains, Ticket release and Retry storm, with titles and summaries", () => {
    expect(scenarios.map(({ id, title, summary }) => ({ id, title, summary }))).toEqual([
      { id: "cold-cache", title: "Cold cache", summary: coldCache.summary },
      { id: "growing-pains", title: "Growing pains", summary: growingPains.summary },
      { id: "ticket-release", title: "Ticket release", summary: ticketRelease.summary },
      { id: "retry-storm", title: "Retry storm", summary: retryStorm.summary },
    ]);
  });

  it.each(scenarios)("$id has an intro with every part filled in, and names the app's requests", ({ id, intro, data }) => {
    for (const part of [intro.setting, intro.whatHappens, intro.watch, intro.watchMore, intro.timeScale, intro.accuracy]) {
      expect(part.trim()).not.toBe("");
    }
    const loaded = handle(null, { type: "load", scenario: data }).events[0];
    if (loaded?.type !== "loaded") throw new Error(`${id} did not load`);
    expect(intro.setting).toContain(loaded.scenario.app.requestClasses.read);
    expect(intro.setting).toContain(loaded.scenario.app.requestClasses.write);
    expect(intro.accuracy).toBe("Capacities and prices are illustrative, not measured on a real system.");
    // The time scale is about time only; the accuracy line says the rest once.
    expect(intro.timeScale).toMatch(/tick/);
    expect(intro.timeScale).not.toMatch(/illustrative|measured|capacit|price/i);
  });

  it("finds a scenario by id for deep links", () => {
    expect(getScenario("growing-pains")?.data).toBe(scenarios[1]?.data);
    expect(getScenario("no-such-scenario")).toBeUndefined();
  });

  it.each(scenarios)("$id loads through handle without errors", ({ id, data }) => {
    const { engine, events } = handle(null, { type: "load", scenario: data });
    expect(events).toEqual([expect.objectContaining({ type: "loaded", scenario: expect.objectContaining({ id }) as unknown })]);
    expect(engine).not.toBeNull();
  });
});

describe("intro facts match the scenario files", () => {
  // The intros repeat numbers from the JSON in words. These checks read the
  // numbers from the files, so changing a file without its intro fails here.
  const NUMBER_WORDS: Readonly<Record<number, string>> = { 3: "three", 4: "four", 6: "six" };
  const FOLD_WORDS: Readonly<Record<number, string>> = { 15: "fifteen times", 20: "twentyfold" };
  const users = (count: number) => `${count.toLocaleString("en-US")} active users`;
  const introText = (id: string) => {
    const intro = getScenario(id)?.intro;
    if (intro === undefined) throw new Error(`no intro for ${id}`);
    return [intro.setting, intro.whatHappens, intro.watch, intro.watchMore, intro.timeScale, intro.accuracy].join(" ");
  };
  const appServers = (nodes: readonly { id: string; config: object }[]) => {
    const config = nodes.find((node) => node.id === "app")?.config;
    if (config === undefined || !("servers" in config) || typeof config.servers !== "number") {
      throw new Error("no app server count");
    }
    return config.servers;
  };

  it("Cold cache: users, app servers, and when the cache fails and comes back", () => {
    const text = introText("cold-cache");
    const [crash, back] = coldCache.incidents;
    if (crash === undefined || back === undefined) throw new Error("no incident");

    expect(text).toContain(users(coldCache.load.users.users));
    expect(text).toContain(`${NUMBER_WORDS[appServers(coldCache.architecture.nodes)] ?? "?"} app servers`);
    expect(text).toContain(`tick ${crash.atTick}`);
    expect(text).toContain(`${crash.atTick / ASSUMED_TICKS_PER_SECOND} seconds at normal speed`);
    expect(text).toContain(`tick ${back.atTick} the cache comes back`);
    expect(back.operations).toEqual([{ op: "setHealth", node: "cache", health: "up" }]);
  });

  it("Cold cache: says there are several ways to respond", () => {
    expect(introText("cold-cache")).toContain("There are several ways to respond:");
  });

  it.each([
    ["Cold cache", coldCache],
    ["Ticket release", ticketRelease],
    ["Retry storm", retryStorm],
  ])("%s: names every choice the scenario offers, so none is singled out by leaving it out", (title, scenario) => {
    const text = introText(scenario.id).toLowerCase();
    const loaded = handle(null, { type: "load", scenario }).events.find((event) => event.type === "loaded");
    if (loaded?.type !== "loaded") throw new Error(`${title} did not load`);
    // "Stop turning away browsing" only undoes "Turn away some browsing".
    const offered = loaded.choices.filter((choice) => choice.id !== "stopShedding");

    expect(offered.map((choice) => choice.id)).toEqual(
      scenario.availableChoices.filter((id) => id !== "stopShedding"),
    );
    for (const choice of offered) expect(text).toContain(choice.label.toLowerCase());
  });

  it("Ticket release: users, app servers, read share, and when the sale opens and ends", () => {
    const text = introText("ticket-release");
    const { base, peak, atTick, durationTicks } = ticketRelease.load.users;

    expect(text).toContain(users(base));
    expect(text).toContain(`${peak.toLocaleString("en-US")} users are active at once, ${FOLD_WORDS[peak / base] ?? "?"}`);
    expect(ticketRelease.summary).toContain(`${peak.toLocaleString("en-US")} people`);
    expect(text).toContain(`${NUMBER_WORDS[appServers(ticketRelease.architecture.nodes)] ?? "?"} app servers`);
    expect(text).toContain(`${ticketRelease.load.readRatio * 10} in 10 requests`);
    expect(text).toContain(`tick ${atTick} (${atTick / ASSUMED_TICKS_PER_SECOND} seconds at normal speed)`);
    expect(text).toContain(`tick ${atTick + durationTicks} the sale is over`);
  });

  it("Retry storm: users, app servers, timeout, retries, load, and when the slowdown starts and ends", () => {
    const text = introText("retry-storm");
    const [slow, back] = retryStorm.incidents;
    const database = retryStorm.architecture.nodes.find((node) => node.id === "db")?.config;
    const retries = retryStorm.architecture.edges.find((edge) => edge.to === "db")?.retries;
    if (slow === undefined || back === undefined || retries === undefined) throw new Error("no incident or retries");

    expect(text).toContain(users(retryStorm.load.users.users));
    expect(text).toContain(`${retryStorm.load.readRatio * 10} in 10 requests`);
    expect(text).toContain(`${NUMBER_WORDS[appServers(retryStorm.architecture.nodes)] ?? "?"} app servers`);
    expect(database).toMatchObject({ timeoutMs: 1000 });
    expect(text).toContain("at most 1 second for the database");
    expect(text).toContain(`up to ${NUMBER_WORDS[retries] ?? "?"} times`);
    expect(db(at(run(retryStorm), slow.atTick - 1)).utilisation).toBeCloseTo(0.8, 6);
    expect(text).toContain("about 80% busy");
    expect(text).toContain(`tick ${slow.atTick} (${slow.atTick / ASSUMED_TICKS_PER_SECOND} seconds at normal speed)`);
    expect(slow.operations).toEqual([{ op: "setHealth", node: "db", health: "degraded", factor: 0.5 }]);
    expect(text).toContain("to half speed");
    expect(text).toContain(`tick ${back.atTick} the job is done`);
    expect(back.operations).toEqual([{ op: "setHealth", node: "db", health: "up" }]);
    expect(retryStorm.summary).toContain(`for ${back.atTick - slow.atTick} seconds`);
  });

  it("Growing pains: growth, app servers, read share and the time scale", () => {
    const text = introText("growing-pains");
    const { from, to } = growingPains.load.users;

    expect(text).toContain(users(from));
    expect(text).toContain(users(to));
    expect(text).toContain(FOLD_WORDS[to / from] ?? "?");
    expect(text).toContain(`${NUMBER_WORDS[appServers(growingPains.architecture.nodes)] ?? "?"} app servers`);
    expect(text).toContain(`${growingPains.load.readRatio * 10} in 10 requests`);
    expect(text).toContain(
      `${growingPains.timeline.durationTicks} ticks stand for ${growingPains.timeline.compressedTime}`,
    );
  });
});

describe("Growing pains", () => {
  // Users grow linearly from 1,000 to 20,000 over 600 ticks; offered load
  // goes from 50 to 1,000 rps. Time is compressed: each tick stands for one
  // representative second of a period of about 6 months / 600. The db
  // (2 cores, 8 ms reads, 10 ms writes) tops out at about 244 rps, so with no
  // choices it saturates around tick 120 (about 4,900 users). The app servers
  // (4 × ~3 ms) handle about 1,250 rps, so they never become the bottleneck.
  const PROACTIVE_TICK = 30;
  const REACTIVE_TICK = 150;
  const none = () => run(growingPains);
  const proactive = (...choices: string[]) => run(growingPains, choices, PROACTIVE_TICK);
  const reactive = (...choices: string[]) => run(growingPains, choices, REACTIVE_TICK);

  it("runs the whole 600-tick timeline", () => {
    for (const metrics of [none(), proactive("addCache"), reactive("addCache")]) expect(metrics).toHaveLength(600);
  });

  describe("with no choices", () => {
    it("starts healthy: an error rate under 0.1% for the first 100 ticks", () => {
      // Not exactly 0: a few requests time out at random even below capacity.
      expect(Math.max(...none().slice(0, 100).map((m) => m.errorRate))).toBeLessThan(0.001);
    });

    it("visibly goes wrong within 60 s of playback", () => {
      // Recorded: end-to-end p99 passes 500 ms at tick 117 (39 s at 3 ticks
      // per second); the error rate passes 1% at tick 147 (49 s).
      const wrong = firstTick(none(), looksWrong);
      expect(wrong).toBeGreaterThan(100);
      expect(wrong).toBeLessThanOrEqual(FIRST_VISIT_TICKS);
      expect(firstTick(none(), (m) => m.errorRate > 0.01)).toBeLessThanOrEqual(FIRST_VISIT_TICKS);
    });

    it("the database, not the app servers, becomes the bottleneck", () => {
      expect(o(none()).peakDbUtilisation).toBeGreaterThan(1);
      expect(Math.max(...none().map((m) => m.nodes["app"]?.utilisation ?? Number.NaN))).toBeLessThan(1);
      expect(at(none(), 599).errorRate).toBeGreaterThan(0.5);
    });
  });

  describe("choices made early (tick 30)", () => {
    it("addAppServer: no improvement, because the db caps throughput, and it costs more", () => {
      const base = o(none());
      const more = o(proactive("addAppServer"));
      for (const measure of MEASURES) {
        expect(Math.abs(more[measure] - base[measure])).toBeLessThanOrEqual(0.05 * base[measure]);
      }
      expect(more.peakDbUtilisation).toBeGreaterThan(1);
      expect(more.finalCostUsd).toBeGreaterThan(base.finalCostUsd);
    });

    it("doing nothing, an index, a cache and an upgrade give clearly different outcomes on both measures", () => {
      // Recorded ranking, best first: cache, index, upgrade, none. The
      // smallest gap between neighbours is about 1.5× (ticks over target,
      // upgrade vs none).
      const ranked = [proactive("addCache"), proactive("addDatabaseIndex"), proactive("upgradeDatabase"), none()].map(o);
      for (const measure of MEASURES) expectClearRanking(ranked, measure, 1.3);
    });

    it("addDatabaseIndex: reads get faster, writes slightly slower, and it costs a little storage", () => {
      const pathP50 = (m: TickMetrics, cls: "read" | "write"): number => {
        const path = m.paths.find((p) => p.class === cls && p.attempt === 0 && p.nodes.join(">") === "lb>app>db");
        if (path === undefined) throw new Error(`no ${cls} path lb>app>db at tick ${m.tick}`);
        return path.p50Ms;
      };
      // Just after the choice, while neither db has a queue to speak of.
      const tick = PROACTIVE_TICK + 1;
      const withIndex = at(proactive("addDatabaseIndex"), tick);
      const without = at(none(), tick);
      // Recorded: read 12 ms -> 6 ms, write 16 ms -> 17.5 ms (lb + app + db).
      expect(pathP50(withIndex, "read")).toBeLessThanOrEqual(0.5 * pathP50(without, "read"));
      expect(pathP50(withIndex, "write")).toBeGreaterThan(pathP50(without, "write"));
      expect(pathP50(withIndex, "write")).toBeLessThan(1.25 * pathP50(without, "write"));
      // The index takes extra storage, so it costs more, but less than any other choice.
      const cost = o(proactive("addDatabaseIndex")).finalCostUsd;
      expect(cost).toBeGreaterThan(o(none()).finalCostUsd);
      expect(cost).toBeLessThan(o(proactive("addAppServer")).finalCostUsd);
    });

    it("addCache: lower db load and p50 mid-run, after a short cold start; writes still reach the db", () => {
      const cached = proactive("addCache");
      expect(at(cached, 300).latency.p50Ms).toBeLessThan(at(none(), 300).latency.p50Ms);
      expect(db(at(cached, 300)).arrivalsRps).toBeLessThan(0.5 * db(at(none(), 300)).arrivalsRps);
      // Writes still go to the db: at least the whole write rate arrives there.
      expect(db(at(cached, 300)).arrivalsRps).toBeGreaterThanOrEqual(at(cached, 300).offeredRps.write);
      // Cold start: the db load falls only as the cache warms up.
      expect(db(at(cached, PROACTIVE_TICK)).arrivalsRps).toBeCloseTo(at(cached, PROACTIVE_TICK).offeredRps.total, 6);
      expect(db(at(cached, PROACTIVE_TICK + 60)).arrivalsRps).toBeLessThan(
        db(at(cached, PROACTIVE_TICK + 10)).arrivalsRps,
      );
    });

    it("upgradeDatabase: the most expensive single choice, and one upgrade is not enough by 20,000 users", () => {
      const cost = (metrics: TickMetrics[]): number => o(metrics).finalCostUsd;
      // Recorded ordering: upgrade > cache > app server > index > none.
      expect(cost(proactive("upgradeDatabase"))).toBeGreaterThan(cost(proactive("addCache")));
      expect(cost(proactive("addCache"))).toBeGreaterThan(cost(proactive("addAppServer")));
      // Vertical scaling buys headroom but has a ceiling: the db still saturates.
      const upgraded = o(proactive("upgradeDatabase"));
      expect(upgraded.peakDbUtilisation).toBeGreaterThan(1);
      expect(upgraded.ticksP99OverTarget).toBeGreaterThan(0);
      expect(upgraded.meanErrorRate).toBeGreaterThan(0.01);
    });

    it("upgrade twice: only just keeps up, at well over the cost of one upgrade", () => {
      const twice = o(proactive("upgradeDatabase", "upgradeDatabase"));
      // Recorded: peak db utilisation 1.02 in the last ticks, with the backlog
      // still too small to time out; no ticks over target, no failures.
      expect(twice.failedRequestSeconds).toBeLessThan(1);
      expect(twice.ticksP99OverTarget).toBe(0);
      expect(twice.peakDbUtilisation).toBeGreaterThanOrEqual(0.9);
      expect(twice.peakDbUtilisation).toBeLessThanOrEqual(1.1);
      expect(twice.finalCostUsd).toBeGreaterThan(o(proactive("upgradeDatabase")).finalCostUsd);
    });

    it("index + cache: no failures over the whole run, for the cost of the cache plus the index's storage", () => {
      const combo = o(proactive("addDatabaseIndex", "addCache"));
      expect(combo.failedRequestSeconds).toBeLessThan(1);
      expect(combo.meanErrorRate).toBeLessThan(NO_ERRORS);
      expect(combo.ticksP99OverTarget).toBe(0);
      expect(combo.peakDbUtilisation).toBeLessThan(1);
      const indexStorage = o(proactive("addDatabaseIndex")).finalCostUsd - o(none()).finalCostUsd;
      expect(combo.finalCostUsd).toBeCloseTo(o(proactive("addCache")).finalCostUsd + indexStorage, 6);
    });
    it("addReadReplica: halves the database's reads, so it stays under 100% for longer, at the price of a second database", () => {
      // Reads are shared equally between the database and the replica; every
      // order still goes to the database. Recorded at tick 200 (about 7,300
      // users): db utilisation 0.85 with a replica, 1.51 without; the
      // replica itself 0.66. With a replica the db passes 100% around tick 245.
      const replicated = proactive("addReadReplica");
      for (let tick = 150; tick <= 200; tick++) {
        expect(db(at(replicated, tick)).utilisation).toBeLessThan(1);
        expect(at(replicated, tick).nodes["replica"]?.utilisation).toBeLessThan(1);
        expect(db(at(none(), tick)).utilisation).toBeGreaterThan(1);
      }
      // Recorded: 428 vs 298 USD a month.
      expect(o(replicated).finalCostUsd).toBeGreaterThan(o(none()).finalCostUsd);
    });

    it("replica + cache: the cache sits in front of both databases, with no failures over the whole run", () => {
      const both = proactive("addReadReplica", "addCache");
      const last = at(both, 599);
      // Everything the cache forwards (its writes and read misses) reaches one
      // of the two: writes go only to the db, read misses are shared.
      expect(last.nodes["replica"]?.arrivalsRps).toBeGreaterThan(0);
      expect(db(last).arrivalsRps + (last.nodes["replica"]?.arrivalsRps ?? 0)).toBeCloseTo(
        last.nodes["cache"]?.forwardedRps ?? Number.NaN,
        6,
      );
      expect(o(both).failedRequestSeconds).toBeLessThan(1);
      expect(o(both).peakDbUtilisation).toBeLessThan(1);
    });

    it("replica + index: the order does not matter, because the index reaches the replica too", () => {
      // An index built on the primary is replicated, so a replica added
      // before the index ends up exactly like one copied from the indexed
      // database. Recorded at tick 599: db 1.025, replica 0.45 either way
      // (without the index on the replica, it would be at 1.80, with failures).
      const replicaFirst = proactive("addReadReplica", "addDatabaseIndex");
      const indexFirst = proactive("addDatabaseIndex", "addReadReplica");
      const utilisations = (metrics: TickMetrics[], tick: number) => ({
        db: db(at(metrics, tick)).utilisation,
        replica: at(metrics, tick).nodes["replica"]?.utilisation,
      });
      for (const tick of [200, 400, 599]) {
        expect(utilisations(replicaFirst, tick)).toEqual(utilisations(indexFirst, tick));
      }
      expect(utilisations(replicaFirst, 599).replica).toBeLessThan(0.5);
      expect(o(replicaFirst)).toEqual(o(indexFirst));
    });

    it("replica, then upgrades: the replica is upgraded with the database, so neither becomes the bottleneck", () => {
      // Recorded at tick 400: db 0.20, replica 0.15; at tick 550: db 0.27,
      // replica 0.21; no errors; 1,548 USD a month. If the upgrades left the
      // replica at 2 cores, it would be at 1.23 and 1.66, with 8% and 18% errors.
      const upgraded = runSchedule(growingPains, [
        [PROACTIVE_TICK, ["addReadReplica"]],
        [100, ["upgradeDatabase"]],
        [200, ["upgradeDatabase"]],
        [300, ["upgradeDatabase"]],
      ]);
      for (const tick of [400, 550]) {
        const m = at(upgraded, tick);
        expect(db(m).utilisation).toBeLessThan(1);
        expect(m.nodes["replica"]?.utilisation).toBeLessThan(1);
        expect(m.errorRate).toBeLessThan(0.01);
      }
      expect(o(upgraded).finalCostUsd).toBeGreaterThan(o(proactive("addReadReplica")).finalCostUsd);
    });
  });

  describe("choices made after errors start (tick 150)", () => {
    // The visitor reacts to what they see. By tick 150 the error rate has
    // been over 1% for a few ticks. The engine applies a choice instantly
    // (no provisioning delay or migration time; see ADR 0002, "Known simplifications"),
    // so relief from the index and the upgrade is immediate here; a real
    // index build or server move takes time.
    /** How soon after the choice the error rate must be back under 1%, in ticks (10 s of playback). */
    const RECOVERY_TICKS = 10 * ASSUMED_TICKS_PER_SECOND;

    const recoveredAt = (metrics: TickMetrics[]): number =>
      firstTick(metrics, (m) => m.tick > REACTIVE_TICK && m.errorRate < 0.01);

    it("the choice is made after errors have started", () => {
      expect(at(none(), REACTIVE_TICK - 1).errorRate).toBeGreaterThan(0.01);
    });

    it.each(["addDatabaseIndex", "addCache", "upgradeDatabase"])(
      "%s brings the error rate under 1% within 30 ticks",
      (choice) => {
        const recovered = recoveredAt(reactive(choice));
        expect(recovered).toBeGreaterThan(REACTIVE_TICK);
        expect(recovered).toBeLessThanOrEqual(REACTIVE_TICK + RECOVERY_TICKS);
      },
    );

    it("the cache recovers more slowly than the index or the upgrade, because it starts cold", () => {
      // Recorded: index and upgrade recover at tick 151, the cache at tick 169.
      const cache = recoveredAt(reactive("addCache"));
      expect(cache).toBeGreaterThan(recoveredAt(reactive("addDatabaseIndex")) + 5);
      expect(cache).toBeGreaterThan(recoveredAt(reactive("upgradeDatabase")) + 5);
    });

    it("addReadReplica brings the db below 100% and errors under 1%, until growth overtakes it again", () => {
      // Recorded: db utilisation 1.17 -> 0.65, errors under 1% at tick 151;
      // the db is over 100% again at tick 243, errors over 1% at tick 276.
      const replicated = reactive("addReadReplica");
      expect(db(at(replicated, REACTIVE_TICK - 1)).utilisation).toBeGreaterThan(1);
      expect(db(at(replicated, REACTIVE_TICK)).utilisation).toBeLessThan(1);
      const recovered = recoveredAt(replicated);
      expect(recovered).toBeGreaterThan(REACTIVE_TICK);
      expect(recovered).toBeLessThanOrEqual(REACTIVE_TICK + RECOVERY_TICKS);
      expect(firstTick(replicated, (m) => m.tick > REACTIVE_TICK && db(m).utilisation > 1)).toBeGreaterThan(
        REACTIVE_TICK + RECOVERY_TICKS,
      );
      expect(firstTick(replicated, (m) => m.tick > recovered && m.errorRate > 0.01)).toBeGreaterThan(recovered);
    });

    it("addAppServer does not help: the error rate stays over 1% to the end", () => {
      expect(recoveredAt(reactive("addAppServer"))).toBe(-1);
      expect(o(reactive("addAppServer")).meanErrorRate).toBeGreaterThanOrEqual(0.95 * o(none()).meanErrorRate);
    });

    it("each fix only buys time as users keep growing: errors return, first after the upgrade, last after the cache", () => {
      // Recorded: errors over 1% again at tick 311 (upgrade), 437 (index), 548 (cache).
      const returnsAt = (metrics: TickMetrics[]) => {
        const recovered = recoveredAt(metrics);
        return firstTick(metrics, (m) => m.tick > recovered && m.errorRate > 0.01);
      };
      const upgrade = returnsAt(reactive("upgradeDatabase"));
      const index = returnsAt(reactive("addDatabaseIndex"));
      const cache = returnsAt(reactive("addCache"));
      expect(upgrade).toBeGreaterThan(REACTIVE_TICK + RECOVERY_TICKS);
      expect(index).toBeGreaterThan(upgrade);
      expect(cache).toBeGreaterThan(index);
    });

    it("the outcomes still rank clearly differently", () => {
      // Same ranking as choosing early: cache, index, upgrade, none. The mean
      // error rate keeps a gap of at least 1.3× between neighbours. Ticks over
      // target are closer at the good end, for two reasons: every run has the
      // same ~33 bad ticks before the choice, and a cache added under heavy
      // load starts cold, so it needs longer to take effect (151 ticks over
      // target after the choice here, against 114 when added at tick 30).
      // Recorded 184 (cache) vs 226 (index), about 1.23×, so that measure is
      // only required to be clearly ordered.
      const ranked = [reactive("addCache"), reactive("addDatabaseIndex"), reactive("upgradeDatabase"), none()].map(o);
      expectClearRanking(ranked, "meanErrorRate", 1.3);
      expectClearRanking(ranked, "ticksP99OverTarget", 1.15);
    });
  });
});

describe("Cold cache", () => {
  // Steady 1,000 rps (20,000 users × 0.05 rps, 90% reads); one tick is one
  // real second. The database is already indexed (reads 2 ms = 8 × 0.25,
  // writes 11.5 ms = 10 × 1.15, 130 GB), so an index is not on offer. The
  // warm cache's hit rate is 0.9, but each write invalidates an entry, so it
  // answers 0.9 × (1 − 0.1 writes) = 81% of reads. The db (2 cores) sees
  // about 270 rps (171 read misses + 100 writes) and runs at about 75%. Without the cache it gets all 1,000 rps, about
  // 150% of its capacity before the retry on cache -> db adds more. The cache
  // crashes at tick 60 and is back, empty, at tick 120; it warms up over 90
  // seconds, so the db recovers gradually.
  const OUTAGE_START = 60;
  const OUTAGE_END = 120;
  const none = () => run(coldCache);
  const before = (metrics: TickMetrics[]) => metrics.slice(0, OUTAGE_START);
  const outage = (metrics: TickMetrics[]) => metrics.slice(OUTAGE_START, OUTAGE_END);

  it("says the database is already indexed, which is why no index is offered", () => {
    expect(coldCache.summary).toMatch(/already indexed/);
    expect(coldCache.availableChoices).not.toContain("addDatabaseIndex");
  });

  it("the warm cache answers about 7 in 10 requests (8 in 10 reads), as the intro and the diagram say", () => {
    // 1,000 rps: 900 reads and 100 writes. Every write and every read miss reaches the db.
    for (const m of before(none())) {
      const readHitRate = 1 - (db(m).arrivalsRps - 100) / 900;
      expect(readHitRate).toBeGreaterThan(0.8);
      expect(readHitRate).toBeLessThan(0.82);
      // The diagram's measure (src/ui/diagram/capacity.ts): the cache's own
      // answers as a share of all requests reaching it, writes included.
      const cache = m.nodes["cache"];
      if (cache === undefined) throw new Error(`tick ${m.tick} has no cache node`);
      const answeredShare = (cache.servedRps - cache.forwardedRps) / cache.servedRps;
      expect(answeredShare).toBeGreaterThan(0.72);
      expect(answeredShare).toBeLessThan(0.74);
    }
    const intro = getScenario("cold-cache")?.intro.whatHappens;
    expect(intro).toMatch(/answers about 7 in 10 of the requests that reach it \(8 in 10 product reads;/);
  });

  it("the db is fine (about 75% utilised) before the outage and over 100% utilised during it", () => {
    for (const m of before(none())) {
      expect(db(m).utilisation).toBeGreaterThan(0.7);
      expect(db(m).utilisation).toBeLessThan(0.8);
    }
    expect(outage(none()).every((m) => db(m).utilisation > 1)).toBe(true);
  });

  it("visibly goes wrong within 60 s of playback, when the cache fails", () => {
    // Recorded: end-to-end p99 passes 500 ms at tick 60, the outage's first
    // tick (20 s at 3 ticks per second); the error rate passes 1% at tick 65
    // (22 s).
    expect(before(none()).every((m) => m.errorRate < NO_ERRORS && m.latency.p99Ms < LATENCY_TARGET_MS)).toBe(true);
    const wrong = firstTick(none(), looksWrong);
    expect(wrong).toBeGreaterThanOrEqual(OUTAGE_START);
    expect(wrong).toBeLessThanOrEqual(FIRST_VISIT_TICKS);
    expect(Math.max(...outage(none()).map((m) => m.errorRate))).toBeGreaterThan(0.2);
  });

  it("after the cache is back, the db recovers gradually as the cache warms up", () => {
    for (let tick = OUTAGE_END + 1; tick <= OUTAGE_END + 60; tick++) {
      expect(db(at(none(), tick)).arrivalsRps).toBeLessThan(db(at(none(), tick - 1)).arrivalsRps);
    }
    // Not at once: errors are still over 1% some ticks after the cache is back.
    expect(at(none(), OUTAGE_END + 10).errorRate).toBeGreaterThan(0.01);
    // Errors fade out and the system ends where it started.
    expect(at(none(), 299).errorRate).toBeLessThan(NO_ERRORS);
    expect(db(at(none(), 299)).arrivalsRps).toBeCloseTo(db(at(none(), 0)).arrivalsRps, 6);
  });

  it("upgrading the db before the outage (tick 30) lets it survive, at a higher cost", () => {
    const upgraded = o(run(coldCache, ["upgradeDatabase"], 30));
    expect(upgraded.failedRequestSeconds).toBeLessThan(0.1 * o(none()).failedRequestSeconds);
    expect(upgraded.ticksP99OverTarget).toBe(0);
    expect(upgraded.peakDbUtilisation).toBeLessThan(1);
    expect(upgraded.finalCostUsd).toBeGreaterThan(o(none()).finalCostUsd);
  });

  it("upgrading during the outage (tick 70) cuts it short (the engine applies upgrades instantly; see ADR 0002)", () => {
    // A real database move takes time and often a failover, so this relief is
    // faster than it would be in practice.
    const late = o(run(coldCache, ["upgradeDatabase"], 70));
    expect(late.failedRequestSeconds).toBeLessThan(0.5 * o(none()).failedRequestSeconds);
    expect(late.failedRequestSeconds).toBeGreaterThan(o(run(coldCache, ["upgradeDatabase"], 30)).failedRequestSeconds);
  });

  it("upgrading the db during the outage brings it below 100% for the rest of it", () => {
    const upgraded = run(coldCache, ["upgradeDatabase"], OUTAGE_START + 1);
    expect(outage(upgraded).filter((m) => m.tick > OUTAGE_START).every((m) => db(m).utilisation < 1)).toBe(true);
  });

  it("a read replica added before the outage, or at its start, takes half the reads off the db: no failures, at a higher cost", () => {
    // Behind the cache, the replica shares the cache's read misses; while the
    // cache is down (bypassed) it shares every read. Recorded during the
    // outage: db utilisation 1.025 with a replica (2.31 without), the replica
    // 0.45. The db is still just over capacity, so its queue grows slowly and
    // p99 goes over target, but nothing times out within the outage.
    // Recorded cost: 550 vs 414 USD a month.
    for (const atTick of [30, OUTAGE_START]) {
      const replicated = run(coldCache, ["addReadReplica"], atTick);
      for (const m of outage(replicated)) {
        expect(db(m).utilisation).toBeLessThan(db(at(none(), m.tick)).utilisation);
      }
      expect(o(replicated).peakDbUtilisation).toBeLessThan(0.5 * o(none()).peakDbUtilisation);
      expect(o(replicated).failedRequestSeconds).toBeLessThan(1);
      expect(o(none()).failedRequestSeconds).toBeGreaterThan(1000);
      expect(o(replicated).finalCostUsd).toBeGreaterThan(o(none()).finalCostUsd);
    }
  });

  it("a read replica added later in the outage still leaves some requests failing, but fewer than doing nothing", () => {
    // Recorded: 2,524 failed requests with a replica added at tick 70, 8,696 at tick 90.
    const failed = (atTick: number) => o(run(coldCache, ["addReadReplica"], atTick)).failedRequestSeconds;
    expect(failed(70)).toBeGreaterThan(1000);
    expect(failed(90)).toBeGreaterThan(failed(70));
    expect(failed(90)).toBeLessThan(o(none()).failedRequestSeconds);
  });

  it("with a replica the db stays just above 100% in the outage: every order still goes to it", () => {
    const replicated = run(coldCache, ["addReadReplica"], 30);
    for (const m of outage(replicated)) {
      expect(db(m).utilisation).toBeGreaterThan(1);
      expect(db(m).utilisation).toBeLessThan(1.1);
      // All 100 orders a second and half of the 900 reads.
      expect(db(m).arrivalsRps).toBeCloseTo(m.offeredRps.write + 0.5 * m.offeredRps.read, 3);
      expect(m.nodes["replica"]?.arrivalsRps).toBeCloseTo(0.5 * m.offeredRps.read, 3);
      // Orders alone use more than half of the db's 2 cores.
      const dbConfig = coldCache.architecture.nodes.find((n) => n.type === "database")?.config;
      const orderShare = (m.offeredRps.write * (dbConfig?.serviceTimeMs?.write ?? 0)) / 1000 / (dbConfig?.cores ?? 1);
      expect(orderShare).toBeGreaterThan(0.5);
      expect(m.failedRps).toBeLessThan(NO_ERRORS);
    }
    // Without the replica the db is far over capacity.
    expect(outage(none()).every((m) => db(m).utilisation > 1.4)).toBe(true);
  });

  it("offers the responses to the outage in a fixed order", () => {
    expect(coldCache.availableChoices).toEqual([
      "restartCache",
      "shedBrowsing",
      "stopShedding",
      "addReadReplica",
      "upgradeDatabase",
      "addAppServer",
    ]);
  });

  it("restarting the cache early gives fewer failures, but the db stays over 100% while the cache warms", () => {
    // The UI applies a choice at the start of the next tick, so the earliest
    // a visitor can restart the crashed cache is tick 61. Recorded: 7,964
    // failed requests (26,962 with no choice); the db is over 100% from
    // tick 60 to 123, against 60 to 182 with no choice.
    const RESTART = OUTAGE_START + 1;
    const restarted = run(coldCache, ["restartCache"], RESTART);
    expect(o(restarted).failedRequestSeconds).toBeLessThan(0.5 * o(none()).failedRequestSeconds);
    // It comes back empty: the db is still over 100% for a while after the restart.
    const overAfterRestart = restarted.filter((m) => m.tick > RESTART && db(m).utilisation > 1).length;
    expect(overAfterRestart).toBeGreaterThan(30);
    expect(at(restarted, RESTART).nodes["cache"]?.health.status).toBe("up");
    // ...but it recovers sooner than when the cache comes back by itself at tick 120.
    const lastOver = (metrics: TickMetrics[]) => Math.max(...metrics.filter((m) => db(m).utilisation > 1).map((m) => m.tick));
    expect(lastOver(restarted)).toBeLessThan(lastOver(none()));
  });

  it("after a restart, the tick 120 incident is reported as changing nothing", () => {
    const back = (metrics: TickMetrics[]) => at(metrics, OUTAGE_END).events.filter((e) => e.kind === "incident");
    expect(back(run(coldCache, ["restartCache"], OUTAGE_START + 1))).toEqual([
      { kind: "incident", text: "The cache server is back, but empty", noEffect: true },
    ]);
    expect(back(none())).toEqual([{ kind: "incident", text: "The cache server is back, but empty" }]);
  });

  it("turning away browsing at the start of the outage keeps the db below 100%, at no extra cost and with no failures at the db", () => {
    // Recorded with shedding from tick 60: db 0.935 during the outage
    // (orders alone use 0.575), p99 150 ms, error rate 0.54: the 540 rps
    // turned away at the load balancer (60% of 900 reads) are its only
    // failures, and none of them is an order. Measured alternatives: 0.5
    // leaves the db at 1.025 (p99 up to 1.9 s), 0.7 gives 0.845.
    const share = 0.6;
    const shedding = run(coldCache, ["shedBrowsing"], OUTAGE_START);
    for (const m of shedding.slice(OUTAGE_START, 200)) {
      expect(db(m).utilisation).toBeLessThan(1);
      expect(db(m).failedRps).toBeLessThan(NO_ERRORS);
      expect(m.nodes["lb"]?.failedRps).toBeCloseTo(share * m.offeredRps.read, 6);
      // What it turns away is all that fails. Failures are not exposed per
      // class, but the load balancer never sheds writes, so this also means
      // no order fails.
      expect(m.failedRps).toBeCloseTo(share * m.offeredRps.read, 6);
      expect(m.latency.p99Ms).toBeLessThan(LATENCY_TARGET_MS);
    }
    expect(o(shedding).finalCostUsd).toBe(o(none()).finalCostUsd);
    // The trade-off: it turns away more requests in total than doing nothing loses to timeouts.
    expect(o(shedding).failedRequestSeconds).toBeGreaterThan(o(none()).failedRequestSeconds);
  });

  it("shedding stays on after the cache has recovered, until it is stopped", () => {
    const shedding = run(coldCache, ["shedBrowsing"], OUTAGE_START);
    // Long after the cache is back and warm, browsing is still turned away.
    expect(at(shedding, 250).nodes["lb"]?.failedRps).toBeCloseTo(0.6 * at(shedding, 250).offeredRps.read, 6);
    expect(at(none(), 250).failedRps).toBeLessThan(NO_ERRORS);

    const stopped = runSchedule(coldCache, [
      [OUTAGE_START, ["shedBrowsing"]],
      [250, ["stopShedding"]],
    ]);
    for (const m of stopped.slice(250)) {
      expect(m.nodes["lb"]?.failedRps).toBe(0);
      expect(m.failedRps).toBeLessThan(NO_ERRORS);
    }
  });

  it("conserves requests end to end with shedding, on its own and stopped during the outage", () => {
    const schedules = [
      run(coldCache, ["shedBrowsing"], OUTAGE_START),
      runSchedule(coldCache, [
        [OUTAGE_START, ["shedBrowsing"]],
        [90, ["stopShedding"]],
      ]),
    ];
    for (const metrics of schedules) {
      const total = (f: (m: TickMetrics) => number) => metrics.reduce((sum, m) => sum + f(m), 0);
      const last = metrics[metrics.length - 1]!;
      const backlog = Object.values(last.nodes).reduce((sum, n) => sum + n.backlog, 0);
      const offered = total((m) => m.offeredRps.total);
      // pendingRetryRps in the last tick is what is still waiting to be retried.
      const accounted = total((m) => m.completedRps) + total((m) => m.failedRps) + backlog + last.pendingRetryRps;
      expect(Math.abs(offered - accounted) / offered).toBeLessThan(1e-9);
    }
  });

  it("adding an app server does not help: the db is the bottleneck", () => {
    const more = o(run(coldCache, ["addAppServer"], 30));
    const base = o(none());
    expect(Math.abs(more.failedRequestSeconds - base.failedRequestSeconds)).toBeLessThanOrEqual(
      0.05 * base.failedRequestSeconds,
    );
    expect(more.finalCostUsd).toBeGreaterThan(base.finalCostUsd);
  });
});

describe("Ticket release", () => {
  // Users jump from 2,000 to 30,000 at tick 90 and back at tick 210; offered
  // load goes from 100 to 1,500 rps (1,200 reads, 300 writes). The app
  // servers (4 × 3.4 ms) handle about 1,176 rps and the db (4 cores, 4 ms)
  // 1,000 rps, so both are too small, and fixing one leaves the other.
  const SALE_START = ticketRelease.load.users.atTick;
  const SALE_END = SALE_START + ticketRelease.load.users.durationTicks;
  const EARLY = 10;
  const LATE = SALE_START + 30;
  /** Six app servers, enough for the peak. */
  const TWO_SERVERS = ["addAppServer", "addAppServer"];
  const none = () => run(ticketRelease);
  const early = (...choices: string[]) => run(ticketRelease, choices, EARLY);
  const late = (...choices: string[]) => run(ticketRelease, choices, LATE);
  const sale = (metrics: TickMetrics[]) => metrics.slice(SALE_START, SALE_END);
  const app = (m: TickMetrics) => m.nodes["app"]?.utilisation ?? Number.NaN;
  const failed = (metrics: TickMetrics[]) => o(metrics).failedRequestSeconds;
  /** Late in the sale, when queues have settled. */
  const settled = (metrics: TickMetrics[]) => at(metrics, SALE_END - 1);

  it("is healthy until the sale opens, goes wrong within 60 s of playback, and recovers after it", () => {
    const wrong = firstTick(none(), looksWrong);
    expect(wrong).toBeGreaterThanOrEqual(SALE_START);
    expect(wrong).toBeLessThanOrEqual(FIRST_VISIT_TICKS);
    expect(Math.max(...sale(none()).map((m) => m.errorRate))).toBeGreaterThan(0.2);
    // The queues drain a while after the sale, not at once.
    expect(looksWrong(at(none(), SALE_END))).toBe(true);
    expect(looksWrong(at(none(), 299))).toBe(false);
  });

  it("with no choices, both the app servers and the db are over capacity", () => {
    expect(app(settled(none()))).toBeGreaterThan(1);
    expect(db(settled(none())).utilisation).toBeGreaterThan(1);
  });

  it("more app servers alone only move the limit: the db gets more load and no more requests succeed", () => {
    const more = early(...TWO_SERVERS);
    expect(app(settled(more))).toBeLessThan(1);
    expect(db(settled(more)).utilisation).toBeGreaterThan(db(settled(none())).utilisation);
    expect(settled(more).completedRps).toBeLessThanOrEqual(1.01 * settled(none()).completedRps);
    // Not fewer failures but more: the app servers' long queue used to hold
    // requests that were answered, slowly, after the sale.
    expect(failed(more)).toBeGreaterThan(failed(none()));
  });

  it.each(["upgradeDatabase", "addCache", "addReadReplica"])(
    "%s alone helps, but leaves the app servers over capacity and many requests failing",
    (choice) => {
      const metrics = early(choice);
      expect(db(settled(metrics)).utilisation).toBeLessThan(1);
      expect(app(settled(metrics))).toBeGreaterThan(1);
      expect(failed(metrics)).toBeLessThan(0.75 * failed(none()));
      expect(failed(metrics)).toBeGreaterThan(0.25 * failed(none()));
    },
  );

  it("app servers plus a cache or a bigger db, well before the sale, get through it, at different costs", () => {
    const cached = early(...TWO_SERVERS, "addCache");
    const upgraded = early(...TWO_SERVERS, "upgradeDatabase");
    for (const metrics of [cached, upgraded]) {
      expect(failed(metrics)).toBeLessThan(1);
      expect(o(metrics).ticksP99OverTarget).toBe(0);
    }
    expect(o(cached).finalCostUsd).toBeLessThan(o(upgraded).finalCostUsd);
    expect(o(cached).finalCostUsd).toBeGreaterThan(o(none()).finalCostUsd);
  });

  it("just before the sale is early enough for a bigger db, but not for a cache, which is still cold when it opens", () => {
    const justBefore = (choice: string) => run(ticketRelease, [...TWO_SERVERS, choice], SALE_START - 10);
    expect(failed(justBefore("upgradeDatabase"))).toBeLessThan(1);
    expect(failed(justBefore("addCache"))).toBeGreaterThan(1000);
  });

  it("app servers plus a replica nearly get through it: every purchase still goes to the one db", () => {
    const replicated = early(...TWO_SERVERS, "addReadReplica");
    expect(db(settled(replicated)).utilisation).toBeGreaterThan(1);
    expect(db(settled(replicated)).utilisation).toBeLessThan(1.1);
    expect(failed(replicated)).toBeGreaterThan(1000);
    expect(failed(replicated)).toBeLessThan(0.2 * failed(none()));
  });

  it("the same choices made 30 ticks into the sale lose requests, more with a cache, which starts cold", () => {
    const upgraded = late(...TWO_SERVERS, "upgradeDatabase");
    const cached = late(...TWO_SERVERS, "addCache");
    expect(failed(upgraded)).toBeGreaterThan(1000);
    expect(failed(cached)).toBeGreaterThan(failed(upgraded));
    expect(failed(cached)).toBeLessThan(failed(none()));
  });

  it("turning away browsing from the start of the sale keeps the rest fast at no cost, but turns away more than doing nothing loses", () => {
    const shedding = run(ticketRelease, ["shedBrowsing"], SALE_START);
    for (const m of sale(shedding)) {
      expect(app(m)).toBeLessThan(1);
      expect(db(m).utilisation).toBeLessThan(1);
      expect(m.latency.p99Ms).toBeLessThan(LATENCY_TARGET_MS);
      // Only browsing is turned away: no purchase fails.
      expect(m.failedRps).toBeCloseTo(0.6 * m.offeredRps.read, 3);
    }
    expect(o(shedding).finalCostUsd).toBe(o(none()).finalCostUsd);
    expect(failed(shedding)).toBeGreaterThan(failed(none()));
  });
});

describe("Retry storm", () => {
  // 800 rps (640 reads, 160 writes) steadily; the db (4 cores, 4 ms) handles
  // 1,000 rps. At half speed (ticks 60 to 79) it handles 500, so requests time
  // out and are sent up to 4 times, and 0.3 of a timed-out request's work is
  // still done. After tick 80 the retries alone keep it over capacity. All
  // the recorded numbers are in scenarios.calibration.test.ts.
  const [SLOW, BACK] = retryStorm.incidents.map((incident) => incident.atTick) as [number, number];
  const LAST = retryStorm.timeline.durationTicks - 1;
  /** When the choices are tried: in the slowdown, soon after it, and long after it. */
  const TIMINGS = [61, 90, 150] as const;
  const ENDS_THE_STORM = ["stopRetries", "skipAbandonedRequests", "upgradeDatabase"] as const;
  const none = () => run(retryStorm);
  const failed = (metrics: TickMetrics[]) => o(metrics).failedRequestSeconds;
  const shedFor = (from: number, to: number) => runSchedule(retryStorm, [[from, ["shedBrowsing"]], [to, ["stopShedding"]]]);
  /** The last tick in which something looked wrong to a visitor. */
  const lastWrong = (metrics: TickMetrics[]) => metrics.filter(looksWrong).at(-1)?.tick ?? -1;
  /** Healthy for the rest of the run, from 10 ticks after `tick` at the latest. */
  const expectHealthyAfter = (metrics: TickMetrics[], tick: number) => {
    expect(lastWrong(metrics)).toBeLessThanOrEqual(tick + 10);
    expect(at(metrics, LAST).errorRate).toBeLessThan(NO_ERRORS);
    expect(db(at(metrics, LAST)).wastedShare).toBeUndefined();
  };
  /** The storm is still going at the last tick. */
  const expectStormAtTheEnd = (metrics: TickMetrics[]) => {
    const final = at(metrics, LAST);
    expect(final.errorRate).toBeGreaterThan(0.7);
    expect(final.retryRps).toBeGreaterThan(final.offeredRps.total);
    expect(db(final).wastedShare).toBeGreaterThan(0.7);
  };
  /** The same file with other retries or another share of abandoned work. */
  const variant = (id: string, { retries = 3, abandonedWorkShare = 0.3 }) => {
    const { nodes, edges } = retryStorm.architecture;
    return {
      ...retryStorm,
      id,
      architecture: {
        ...retryStorm.architecture,
        nodes: nodes.map((node) => (node.id === "db" ? { ...node, config: { ...node.config, abandonedWorkShare } } : node)),
        edges: edges.map((edge) => (edge.to === "db" ? { ...edge, retries } : edge)),
      },
    };
  };

  it("is healthy until the db slows down, and goes wrong within 60 s of playback", () => {
    const wrong = firstTick(none(), looksWrong);
    expect(wrong).toBeGreaterThanOrEqual(SLOW);
    expect(wrong).toBeLessThanOrEqual(FIRST_VISIT_TICKS);
    // Latency first; errors a few ticks later, when the retries run out.
    const errors = firstTick(none(), (m) => m.errorRate > 0.01);
    expect(errors).toBeGreaterThan(wrong);
    expect(errors).toBeLessThan(BACK);
  });

  it("with no choices, errors last to the final tick although the db is back at full speed and the load never changed", () => {
    for (const m of none().slice(BACK)) {
      expect(db(m).health.status).toBe("up");
      expect(m.offeredRps.total).toBeCloseTo(800, 6);
      expect(m.errorRate).toBeGreaterThan(0.5);
      expect(db(m).utilisation).toBeGreaterThan(2);
    }
    expectStormAtTheEnd(none());
    // A partial outage: some requests still succeed.
    expect(at(none(), LAST).completedRps).toBeGreaterThan(100);
  });

  it("the app servers are not the bottleneck", () => {
    for (const m of none()) expect(m.nodes["app"]?.utilisation).toBeLessThan(0.7);
  });

  it.each([
    ["without retries", variant("no-retries", { retries: 0 })],
    ["with a db that skips abandoned requests", variant("no-waste", { abandonedWorkShare: 0 })],
  ])("%s, the same slowdown hurts but recovers by itself", (_, scenario) => {
    const metrics = run(scenario);
    expect(failed(metrics)).toBeGreaterThan(1000);
    expectHealthyAfter(metrics, BACK);
  });

  describe.each(ENDS_THE_STORM)("%s", (choice) => {
    it.each(TIMINGS)("at tick %i ends the storm, once the db is also back at full speed", (tick) => {
      expectHealthyAfter(run(retryStorm, [choice], tick), Math.max(tick, BACK));
    });

    it("loses more requests the later it is made (ticks 61, 90 and 150), and fewer than no choice", () => {
      const [early, soon, late] = TIMINGS.map((tick) => failed(run(retryStorm, [choice], tick)));
      expect(soon).toBeGreaterThan((early ?? Number.NaN) + 5000);
      expect(late).toBeGreaterThan(2 * (soon ?? Number.NaN));
      expect(late).toBeLessThan(0.5 * failed(none()));
    });
  });

  it("only the upgrade costs money", () => {
    const cost = (choice: string) => o(run(retryStorm, [choice], 90)).finalCostUsd;
    expect(cost("upgradeDatabase")).toBeGreaterThan(o(none()).finalCostUsd);
    expect(cost("stopRetries")).toBe(o(none()).finalCostUsd);
    expect(cost("skipAbandonedRequests")).toBe(o(none()).finalCostUsd);
  });

  it("stopping retries in the storm fails every request that was waiting for one, at once", () => {
    const stopped = run(retryStorm, ["stopRetries"], 90);
    expect(at(stopped, 90).failedRps).toBeGreaterThan(2 * at(none(), 90).failedRps);
    expect(at(stopped, 92).errorRate).toBeLessThan(0.01);
  });

  it.each(TIMINGS)("adding an app server at tick %i does not help: the db is the bottleneck", (tick) => {
    const metrics = run(retryStorm, ["addAppServer"], tick);
    expectStormAtTheEnd(metrics);
    expect(failed(metrics)).toBeCloseTo(failed(none()), 3);
    expect(o(metrics).finalCostUsd).toBeGreaterThan(o(none()).finalCostUsd);
  });

  it.each([
    [61, 100],
    [90, 100],
    [150, 160],
  ])("turning away browsing from tick %i to tick %i, past the slowdown, ends the storm for good", (from, to) => {
    const metrics = shedFor(from, to);
    expectHealthyAfter(metrics, to);
    // All traffic is let through again, and the db copes with it.
    expect(at(metrics, LAST).completedRps).toBeCloseTo(800, 3);
    expect(failed(metrics)).toBeLessThan(0.5 * failed(none()));
  });

  it("letting browsing back in while the db is still slow (tick 71) brings the storm back, and it stays", () => {
    // While shedding was on, the slow db was only just over capacity.
    expect(db(at(shedFor(61, 71), 70)).utilisation).toBeLessThan(1.1);
    expectStormAtTheEnd(shedFor(61, 71));
  });

  it("turning away browsing for a single tick in the storm (tick 90) is too short to end it", () => {
    expectStormAtTheEnd(shedFor(90, 91));
  });

  it.each(TIMINGS)("turning away browsing from tick %i and never stopping ends the storm, but keeps turning views away", (tick) => {
    const metrics = run(retryStorm, ["shedBrowsing"], tick);
    const final = at(metrics, LAST);
    expect(db(final).utilisation).toBeLessThan(1);
    expect(db(final).wastedShare).toBeUndefined();
    // Only browsing is turned away: no order fails.
    expect(final.failedRps).toBeCloseTo(0.6 * final.offeredRps.read, 3);
    expect(failed(metrics)).toBeLessThan(failed(none()));
  });
});

function o(metrics: TickMetrics[]): Outcome {
  return outcome(metrics);
}
