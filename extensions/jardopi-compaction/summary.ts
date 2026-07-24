/**
 * jardopi-compaction — templated compaction summary schema.
 * Orthogonal to segments.ts, which persists raw transcript pointers, not a structured summary.
 */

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

/** Folds the fixed schema into `base` so nothing load-bearing gets summarized away. */
export function buildTemplatedInstructions(base: string): string {
  const lines = SUMMARY_SECTIONS.map((section) => `- **${section.heading}:** ${section.hint}`);
  return (
    `${base}\n\n` +
    "Structure the summary under these exact headings so nothing load-bearing is " +
    'dropped (write "none" for an empty section rather than omitting it):\n' +
    lines.join("\n")
  );
}
