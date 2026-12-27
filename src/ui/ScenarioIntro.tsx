// The loaded scenario's intro: the app, what is about to happen, what to
// watch, and the time scale and accuracy. Always visible, so a first-time
// visitor reads it before pressing play; it is short enough not to need
// collapsing. The text lives with the scenarios (src/scenarios/index.ts).
// The accuracy line ends with a link to the assumptions page; the parent
// passes a ref to it so focus can return there from that page.

import type { Ref } from "react";

import type { ScenarioIntro as Intro } from "../scenarios/index.ts";
import { ASSUMPTIONS_HASH } from "./view.ts";

export interface ScenarioIntroProps {
  readonly title: string;
  readonly intro: Intro;
  /** Called when the visitor follows the link to the assumptions page. */
  readonly onOpenAssumptions?: () => void;
  readonly assumptionsLinkRef?: Ref<HTMLAnchorElement>;
}

export function ScenarioIntro({ title, intro, onOpenAssumptions, assumptionsLinkRef }: ScenarioIntroProps) {
  return (
    <section className="app__panel app__intro" aria-labelledby="intro-heading">
      <h2 id="intro-heading">About {title}</h2>
      <p className="intro__text">{intro.setting}</p>
      <p className="intro__text">{intro.whatHappens}</p>
      <p className="intro__text">
        <strong>What to watch: </strong>
        {intro.watch}
      </p>
      <p className="intro__text intro__accuracy">
        {intro.accuracy}{" "}
        <a ref={assumptionsLinkRef} href={ASSUMPTIONS_HASH} onClick={onOpenAssumptions}>
          What the model leaves out
        </a>
      </p>
    </section>
  );
}
