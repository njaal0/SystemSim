// Public API of the choices module. The engine entry point will re-export
// from here; other modules should not import these files directly (ADR 0003).

export { choiceIds, getChoice } from "./registry.ts";
export { CHOICE_TUNING } from "./tuning.ts";
export type { Choice } from "./types.ts";
