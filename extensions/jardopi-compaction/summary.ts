/**
 * jardopi-compaction — templated compaction summary (T-216).
 *
 * A fixed schema folded into the summarize-from-here instructions so the summary
 * always carries the load-bearing fields (goal / progress / what's-left /
 * critical files / failing tests) instead of tersing them away.
 *
 * T-201 parity: segments recovery (see `segments.ts`) is ORTHOGONAL — it persists
 * the raw pre-compaction transcript as re-readable file pointers but writes NO
 * structured summary. So the schema below is a genuine gap, not a duplicate; it
 * composes with segments (the templated string is what `withSegmentPointers`
 * wraps its pointer block around).
 */

/** One load-bearing section of the summary schema: a heading + what fills it. */
export interface SummarySection {
  readonly heading: string;
  readonly hint: string;
}

/** The fixed schema — every compaction summary must carry these, in this order. */
export const SUMMARY_SECTIONS: readonly SummarySection[] = [
  { heading: "Goal", hint: "the overall objective still being pursued" },
  { heading: "Progress", hint: "what has been done and decided so far" },
  { heading: "What's left", hint: "the remaining steps and unfinished work" },
  { heading: "Critical files", hint: "exact paths touched, or needed next" },
  { heading: "Failing tests", hint: "known-failing tests/checks, or 'none known'" },
];

/**
 * Fold the fixed schema into `base`. The result asks the summarizer to write
 * every section under its exact heading (and to write "none" rather than omit an
 * empty one), so nothing load-bearing is summarized away.
 */
export function buildTemplatedInstructions(base: string): string {
  const lines = SUMMARY_SECTIONS.map((section) => `- **${section.heading}:** ${section.hint}`);
  return (
    `${base}\n\n` +
    "Structure the summary under these exact headings so nothing load-bearing is " +
    'dropped (write "none" for an empty section rather than omitting it):\n' +
    lines.join("\n")
  );
}
