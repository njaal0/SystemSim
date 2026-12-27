// The loaded scenario's intro, as a slim band above the diagram: the title,
// the one-line summary, what to watch (one sentence) and the accuracy line
// are always visible, so a first-time visitor reads them before pressing
// play, even on a phone. The setting, what happens, more on what to watch
// and the time scale sit in a native "Read more" disclosure (<details>),
// collapsed by default, so the diagram stays in the first screen. The text
// lives with the scenarios (src/scenarios/index.ts).
//
// The title and the body are two blocks, so from 1024 px the title can take
// a column of its own beside the rest (App.css).
//
// The accuracy line ends with a link to the assumptions page; the parent
// passes a ref to it so focus can return there from that page.

import type { Ref } from "react";

import type { ScenarioIntro as Intro } from "../scenarios/index.ts";
import { ASSUMPTIONS_HASH } from "./view.ts";

export interface ScenarioIntroProps {
  readonly title: string;
  /** The scenario's one-line summary, shown under the title. */
  readonly summary: string;
  readonly intro: Intro;
  /** Called when the visitor follows the link to the assumptions page. */
  readonly onOpenAssumptions?: () => void;
  readonly assumptionsLinkRef?: Ref<HTMLAnchorElement>;
}

export function ScenarioIntro({ title, summary, intro, onOpenAssumptions, assumptionsLinkRef }: ScenarioIntroProps) {
  return (
    <section className="app__panel app__intro" aria-labelledby="intro-heading">
      <h2 id="intro-heading" className="intro__title">
        About {title}
      </h2>
      <div className="intro__body">
        <p className="intro__summary">{summary}</p>
        <p className="intro__watch">
          <strong>What to watch: </strong>
          {intro.watch}
        </p>
        <details className="intro__more">
          <summary className="intro__toggle">Read more</summary>
          <p className="intro__text">{intro.setting}</p>
          <p className="intro__text">{intro.whatHappens}</p>
          <p className="intro__text">{intro.watchMore}</p>
          <p className="intro__text">{intro.timeScale}</p>
        </details>
        <p className="intro__accuracy">
          {intro.accuracy}{" "}
          <a ref={assumptionsLinkRef} href={ASSUMPTIONS_HASH} onClick={onOpenAssumptions}>
            What the model leaves out
          </a>
        </p>
      </div>
    </section>
  );
}
