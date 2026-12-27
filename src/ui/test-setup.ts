import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library only unmounts automatically when Vitest globals are on.
// They are off here, so unmount rendered components after every UI test.
// Also forget a stored theme, so no test starts in the theme another left.
afterEach(() => {
  cleanup();
  localStorage.clear();
});

// jsdom has HTMLDialogElement and its `open` attribute, but not showModal or
// close. This stand-in does what the debrief relies on: showModal sets
// `open`, close removes it and fires "close", and Escape inside an open
// dialog closes it, as a browser does. It does not make the rest of the page
// inert or move focus; the debrief moves focus itself, and the browser tests
// (e2e/) check the real dialog, including Escape.
if (typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal !== "function") {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.open) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !(event.target instanceof Element)) return;
    event.target.closest<HTMLDialogElement>("dialog[open]")?.close();
  });
}
