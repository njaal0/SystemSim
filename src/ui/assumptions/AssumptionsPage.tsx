// The assumptions page (#assumptions): what the numbers are and are not, and
// every known simplification, from content.ts. Sources are shown by their
// labels (SOURCE_LABELS), so CLAUDE.md reads as the project notes.
//
// App shows it in place of the simulator, while the run stays in App's
// playback state, so "Back to the simulator" returns to the same run. On
// opening, focus moves to the page's heading (tabIndex -1, so it can take
// focus without joining the tab order), so keyboard and screen reader users
// start at the top of the new page.

import { useEffect, useRef } from "react";

import { ASSUMPTION_SECTIONS, ASSUMPTIONS_INTRO, SOURCE_LABELS } from "./content.ts";
import "./AssumptionsPage.css";

export function AssumptionsPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <main className="assumptions" aria-labelledby="assumptions-heading">
      <a className="assumptions__back" href="#">
        Back to the simulator
      </a>
      <h2 id="assumptions-heading" ref={headingRef} tabIndex={-1} className="assumptions__title">
        Assumptions and limits
      </h2>
      <p className="assumptions__intro">{ASSUMPTIONS_INTRO}</p>

      {ASSUMPTION_SECTIONS.map((section) => (
        <section key={section.id} className="assumptions__section" aria-labelledby={`assumptions-${section.id}`}>
          <h3 id={`assumptions-${section.id}`}>{section.heading}</h3>
          <dl className="assumptions__list">
            {section.entries.map((entry) => (
              <div key={entry.id} id={`assumption-${entry.id}`} className="assumptions__entry">
                <dt>{entry.heading}</dt>
                <dd>
                  {entry.text} <span className="assumptions__source">Source: {SOURCE_LABELS[entry.source]}.</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}

      <a className="assumptions__back assumptions__back--end" href="#">
        Back to the simulator
      </a>
    </main>
  );
}
