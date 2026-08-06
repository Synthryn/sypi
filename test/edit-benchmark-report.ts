export interface EditFormatRun {
  readonly format: string;
  /** Every edit call reported ok — a weaker bar than landing the expected tree. */
  readonly succeeded: boolean;
  readonly exact: boolean;
  readonly calls: number;
  readonly edits: number;
}

export interface EditFormatSummary {
  readonly format: string;
  readonly cases: number;
  readonly succeeded: number;
  readonly exact: number;
  readonly meanCalls: number;
  readonly meanEdits: number;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

export function summarizeEditFormats(runs: readonly EditFormatRun[]): EditFormatSummary[] {
  const groups = new Map<string, EditFormatRun[]>();
  for (const run of runs) {
    const group = groups.get(run.format) ?? [];
    group.push(run);
    groups.set(run.format, group);
  }
  return [...groups.entries()]
    .map(([format, group]) => ({
      format,
      cases: group.length,
      succeeded: group.filter((run) => run.succeeded).length,
      exact: group.filter((run) => run.exact).length,
      meanCalls: mean(group.map((run) => run.calls)),
      meanEdits: mean(group.map((run) => run.edits)),
    }))
    .toSorted((left, right) => left.format.localeCompare(right.format));
}

function percent(value: number, total: number): string {
  return total === 0 ? "0%" : `${Math.round((value / total) * 100)}%`;
}

/** A deterministic table, intended for local benchmark output rather than release evidence. */
export function renderEditFormatReport(summaries: readonly EditFormatSummary[]): string {
  const header = [
    "| format | cases | success | exact | calls/case | edits/case |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  const rows = summaries.map(
    (summary) =>
      `| ${summary.format} | ${summary.cases} | ${percent(summary.succeeded, summary.cases)} | ` +
      `${percent(summary.exact, summary.cases)} | ${summary.meanCalls.toFixed(2)} | ` +
      `${summary.meanEdits.toFixed(2)} |`,
  );
  return [...header, ...rows].join("\n");
}
