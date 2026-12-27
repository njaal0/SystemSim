// The stat tiles: the latest tick's p99 latency, error rate, throughput and
// illustrative monthly cost, as four headline numbers above the graphs.
//
// The numbers come from currentStats (stats.ts), which decides what each tile
// says; this component only lays them out. A description list, so a screen
// reader hears each label with its value and detail. There is no aria-live:
// the numbers change three times a second, and announcing each change would
// drown everything else out. The event log announces what happens.
//
// A warning tile (p99 over the target, nothing completed, requests failing)
// is marked by colour and by its detail text, so the colour is never the only
// signal.

import { useId } from "react";

import type { TickMetrics } from "../../engine/index.ts";
import { currentStats, NO_VALUE } from "./stats.ts";
import "./StatTiles.css";

export interface StatTilesProps {
  /** Metrics of the latest tick, or undefined before the first tick. */
  readonly latest: TickMetrics | undefined;
  /** The latency target in ms that p99 is compared with. */
  readonly latencyTargetMs: number;
}

export function StatTiles({ latest, latencyTargetMs }: StatTilesProps) {
  const headingId = useId();
  const tiles = currentStats(latest, latencyTargetMs);

  return (
    <section className="stat-tiles" aria-labelledby={headingId}>
      <h2 id={headingId} className="caps-label stat-tiles__heading">
        Latest tick
      </h2>
      <dl className="stat-tiles__list">
        {tiles.map((tile) => (
          <div key={tile.id} className="stat-tile" data-status={tile.status} data-stat={tile.id}>
            <dt className="stat-tile__label">{tile.label}</dt>
            <dd className="stat-tile__value">
              <span className="stat-tile__number">{tile.display}</span>
              {tile.display !== NO_VALUE && <span className="stat-tile__unit"> {tile.unit}</span>}
            </dd>
            <dd className="stat-tile__detail">{tile.detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
