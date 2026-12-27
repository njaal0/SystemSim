// The event log: every incident, choice, rejected choice and note so far,
// newest first.
//
// Screen readers: the visible list is not a live region, because notes can
// come several at a time. A separate, visually hidden live region announces
// only the latest incident, choice or rejected choice. The list has an explicit
// role="list" because VoiceOver drops list semantics when list-style is none.

import type { LogEntry } from "./playback/index.ts";

export interface EventLogProps {
  readonly events: readonly LogEntry[];
}

const ANNOUNCED_KINDS: ReadonlySet<LogEntry["kind"]> = new Set(["incident", "choice", "rejected"]);

export function EventLog({ events }: EventLogProps) {
  const newestFirst = [...events].reverse();
  const announced = newestFirst.find((entry) => ANNOUNCED_KINDS.has(entry.kind));

  return (
    <section className="app__panel app__events" aria-labelledby="events-heading">
      <h2 id="events-heading">Events</h2>
      <p className="visually-hidden" aria-live="polite">
        {announced === undefined ? "" : `Tick ${String(announced.tick)}, ${announced.kind}: ${announced.text}`}
      </p>
      {newestFirst.length === 0 ? (
        <p className="event-log__empty">No events yet.</p>
      ) : (
        <ol className="event-log" role="list">
          {newestFirst.map((entry, index) => (
            <li key={events.length - index} className={`event-log__entry event-log__entry--${entry.kind}`}>
              <span className="event-log__tick">Tick {entry.tick}</span>
              <span className="event-log__kind">{entry.kind}</span>
              <span className="event-log__text">{entry.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
