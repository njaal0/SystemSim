// Test-only: shared by the debrief and App tests, never imported by the app.
//
// The debrief compares runs without judging them (CLAUDE.md: a simulator,
// not a game). These are words and phrases that would turn a comparison into
// a verdict. "Worst" is listed too: the debrief says "highest p99", a
// measurement, rather than "worst p99", which reads as a judgement.

export const RANKING_WORDS = [
  "better",
  "worse",
  "best",
  "worst",
  "win",
  "wins",
  "won",
  "winner",
  "lose",
  "loser",
  "score",
  "improved",
  "improvement",
  "success",
  "successful",
  "optimal",
  "well done",
] as const;

/** The ranking words that appear in `text` as whole words, ignoring case. */
export function rankingWordsIn(text: string): string[] {
  return RANKING_WORDS.filter((word) => new RegExp(String.raw`\b${word}\b`, "i").test(text));
}
