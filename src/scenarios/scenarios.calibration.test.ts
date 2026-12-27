// Calibration record of the built-in scenarios: the exact outcome of each run.
//
// These snapshots pin the numbers, not the stories (scenarios.test.ts checks
// the stories). Updating them (`npx vitest run -u`) is expected whenever the
// scenario data or the engine's tuning changes; review the new numbers
// against the stories before accepting them. All numbers are illustrative.

import { describe, expect, it } from "vitest";

import coldCache from "./cold-cache.json";
import growingPains from "./growing-pains.json";
import { outcome, run, table } from "./scenarioRuns.ts";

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
