// ILLUSTRATIVE numbers used by the choices, kept in one place. They are not
// measurements of any real system; they only make the choices behave
// plausibly and comparably. Prices live with each component type
// (`monthlyCostUsd` in components/), so a choice's cost is simply the cost
// of the config it leads to.

export const CHOICE_TUNING = {
  /** addAppServer stops being available at this many app servers. */
  maxAppServers: 32,
  /** upgradeDatabase multiplies the database's cores by this... */
  databaseCoreMultiplier: 2,
  /** ...up to this many cores, the biggest server on offer. */
  maxDatabaseCores: 64,
  /** addDatabaseIndex multiplies the read service time by this (reads find rows faster)... */
  indexReadServiceFactor: 0.25,
  /** ...and the write service time by this (every write also updates the index). */
  indexWriteServiceFactor: 1.15,
  /** ...and the storage by this (the index is stored alongside the table). */
  indexStorageFactor: 1.3,
  /**
   * shedBrowsing turns away this share of reads at the load balancer. A whole
   * number of tenths, as the description says "6 in 10". The smallest of the
   * measured shares (0.5, 0.6 and 0.7) that keeps Cold cache's database below
   * 100% through the cache outage, as an operator would size shedding to the
   * overload (see shedBrowsing.ts).
   */
  shedReadShare: 0.6,
} as const;
