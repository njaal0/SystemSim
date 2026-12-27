// Which view the page shows: the simulator, or the assumptions page. The
// choice lives in the URL's hash, so the assumptions page has a link of its
// own (#assumptions) and the browser's back button works, with no router:
// `#assumptions` shows the page, anything else (no hash, or `#`) shows the
// simulator. ADR 0005 decision 9.

import { useSyncExternalStore } from "react";

export const ASSUMPTIONS_HASH = "#assumptions";

export type View = "simulator" | "assumptions";

function currentView(): View {
  return window.location.hash === ASSUMPTIONS_HASH ? "assumptions" : "simulator";
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
  };
}

/** The view the URL's hash asks for, updated on every hash change. */
export function useView(): View {
  return useSyncExternalStore(subscribe, currentView);
}
