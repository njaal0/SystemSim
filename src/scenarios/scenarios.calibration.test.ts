// Calibration record of the built-in scenarios: the exact outcome of each run.
//
// These snapshots pin the numbers, not the stories (scenarios.test.ts checks
// the stories). Updating them (`npx vitest run -u`) is expected whenever the
// scenario data or the engine's tuning changes; review the new numbers
// against the stories before accepting them. All numbers are illustrative.

import { describe, expect, it } from "vitest";

import coldCache from "./cold-cache.json";
import growingPains from "./growing-pains.json";
import retryStorm from "./retry-storm.json";
import ticketRelease from "./ticket-release.json";
import { outcome, run, runSchedule, table, type Schedule } from "./scenarioRuns.ts";

const GROWING_PAINS_RUNS: ReadonlyArray<[string, string[]]> = [
  ["none", []],
  ["addAppServer", ["addAppServer"]],
  ["addDatabaseIndex", ["addDatabaseIndex"]],
  ["addCache", ["addCache"]],
  ["upgradeDatabase", ["upgradeDatabase"]],
  ["index + cache", ["addDatabaseIndex", "addCache"]],
  ["upgrade twice", ["upgradeDatabase", "upgradeDatabase"]],
  ["addReadReplica", ["addReadReplica"]],
  ["replica + upgrade", ["addReadReplica", "upgradeDatabase"]],
];

function growingPainsTable(atTick: number): string {
  return table(GROWING_PAINS_RUNS.map(([name, choices]) => [name, outcome(run(growingPains, choices, atTick))]));
}

describe("calibration: Growing pains", () => {
  it("choices made at tick 30", () => {
    expect(growingPainsTable(30)).toMatchInlineSnapshot(`
      "run                    p99>500ms mean-err fail-req-s cost$ db-util
      none                         483    0.431     180123   298    4.10
      addAppServer                 483    0.431     180123   333    4.10
      addDatabaseIndex             193    0.059      31502   304    1.47
      addCache                     114    0.003       1629   338    1.18
      upgradeDatabase              321    0.168      81992   378    2.05
      index + cache                  0    0.000          0   344    0.75
      upgrade twice                  0    0.000          0   538    1.02
      addReadReplica               366    0.171      82699   428    2.30
      replica + upgrade             75    0.003       2033   588    1.15"
    `);
  });

  it("choices made at tick 150", () => {
    expect(growingPainsTable(150)).toMatchInlineSnapshot(`
      "run                    p99>500ms mean-err fail-req-s cost$ db-util
      none                         483    0.431     180123   298    4.10
      addAppServer                 483    0.431     180123   333    4.10
      addDatabaseIndex             226    0.059      31604   304    1.47
      addCache                     184    0.006       2217   338    1.18
      upgradeDatabase              355    0.168      82094   378    2.05
      index + cache                 33    0.001        103   344    1.17
      upgrade twice                 33    0.001        103   538    1.17
      addReadReplica               403    0.171      82804   428    2.30
      replica + upgrade            108    0.004       2136   588    1.17"
    `);
  });
});

describe("calibration: Cold cache", () => {
  it("every run", () => {
    const runs: ReadonlyArray<[string, string[], number]> = [
      ["none", [], 0],
      ["upgradeDatabase @30", ["upgradeDatabase"], 30],
      ["upgradeDatabase @70", ["upgradeDatabase"], 70],
      ["addAppServer @30", ["addAppServer"], 30],
      ["restartCache @61", ["restartCache"], 61],
      ["shedBrowsing @60", ["shedBrowsing"], 60],
      ["addReadReplica @30", ["addReadReplica"], 30],
      ["addReadReplica @70", ["addReadReplica"], 70],
    ];
    expect(table(runs.map(([name, choices, atTick]) => [name, outcome(run(coldCache, choices, atTick))]))).toMatchInlineSnapshot(`
      "run                    p99>500ms mean-err fail-req-s cost$ db-util
      none                         139    0.090      26962   414    2.31
      upgradeDatabase @30            0    0.000          0   494    0.75
      upgradeDatabase @70           13    0.005       1300   494    2.31
      addAppServer @30             139    0.090      26962   449    2.31
      restartCache @61              80    0.026       7964   414    2.18
      shedBrowsing @60               0    0.432     129600   414    0.93
      addReadReplica @30            86    0.000          0   550    1.03
      addReadReplica @70            95    0.008       2524   550    2.31"
    `);
  });
});

describe("calibration: Ticket release", () => {
  it("every run", () => {
    const servers = ["addAppServer", "addAppServer"];
    const runs: ReadonlyArray<[string, string[], number]> = [
      ["none", [], 0],
      ["2 servers @10", servers, 10],
      ["addCache @10", ["addCache"], 10],
      ["addReadReplica @10", ["addReadReplica"], 10],
      ["upgradeDatabase @10", ["upgradeDatabase"], 10],
      ["2 + cache @10", [...servers, "addCache"], 10],
      ["2 + replica @10", [...servers, "addReadReplica"], 10],
      ["2 + upgrade @10", [...servers, "upgradeDatabase"], 10],
      ["2 + cache @120", [...servers, "addCache"], 120],
      ["2 + upgrade @120", [...servers, "upgradeDatabase"], 120],
      ["shedBrowsing @90", ["shedBrowsing"], 90],
    ];
    expect(table(runs.map(([name, choices, atTick]) => [name, outcome(run(ticketRelease, choices, atTick))]))).toMatchInlineSnapshot(`
      "run                    p99>500ms mean-err fail-req-s cost$ db-util
      none                         132    0.111      48104   378    1.18
      2 servers @10                121    0.129      58004   448    1.50
      addCache @10                 129    0.060      27063   418    0.67
      addReadReplica @10           129    0.060      27063   588    0.82
      upgradeDatabase @10          129    0.060      27063   538    0.59
      2 + cache @10                  0    0.000          0   488    0.85
      2 + replica @10              117    0.008       3433   658    1.05
      2 + upgrade @10                0    0.000          0   608    0.75
      2 + cache @120                94    0.046      22736   488    1.76
      2 + upgrade @120              63    0.009       3298   608    1.18
      shedBrowsing @90               0    0.336      90720   378    0.96"
    `);
  });
});

describe("calibration: Retry storm", () => {
  it("every run", () => {
    // The db slows down at tick 60 and is back at full speed at tick 80.
    const choices = ["stopRetries", "skipAbandonedRequests", "upgradeDatabase", "shedBrowsing", "addAppServer"];
    const runs: ReadonlyArray<[string, Schedule]> = [
      ["none", []],
      ...choices.flatMap((choice) =>
        [61, 90, 150].map((tick): [string, Schedule] => [`${choice.replace("Requests", "")} @${tick}`, [[tick, [choice]]]]),
      ),
      ...([[61, 71], [61, 100], [90, 91], [90, 100], [150, 160]] as const).map(([from, to]): [string, Schedule] => [
        `shed @${from}, stop @${to}`,
        [[from, ["shedBrowsing"]], [to, ["stopShedding"]]],
      ]),
    ];
    expect(table(runs.map(([name, schedule]) => [name, outcome(runSchedule(retryStorm, schedule))]))).toMatchInlineSnapshot(`
      "run                    p99>500ms mean-err fail-req-s cost$ db-util
      none                         224    0.619     147382   378    6.40
      stopRetries @61               20    0.033       7863   378    1.60
      stopRetries @90               16    0.077      18867   378    6.40
      stopRetries @150              76    0.232      55975   378    6.40
      skipAbandoned @61             26    0.018       4204   378    4.60
      skipAbandoned @90             22    0.077      17650   378    6.40
      skipAbandoned @150            82    0.232      54735   378    6.40
      upgradeDatabase @61            1    0.000          0   538    1.60
      upgradeDatabase @90           15    0.075      16855   538    6.40
      upgradeDatabase @150          75    0.229      53853   538    6.40
      shedBrowsing @61              21    0.382      91776   378    1.60
      shedBrowsing @90              20    0.410      98814   378    6.40
      shedBrowsing @150             80    0.469     112955   378    6.40
      addAppServer @61             224    0.619     147382   413    6.40
      addAppServer @90             224    0.619     147382   413    6.40
      addAppServer @150            224    0.619     147382   413    6.40
      shed @61, stop @71           233    0.605     143519   378    6.40
      shed @61, stop @100           21    0.062      14976   378    1.60
      shed @90, stop @91           224    0.610     145223   378    6.40
      shed @90, stop @100           20    0.090      22014   378    6.40
      shed @150, stop @160          80    0.245      59195   378    6.40"
    `);
  });
});
