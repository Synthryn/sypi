/**
 * test/bench/report — render the collected {@link BenchResult}s as a table.
 *
 * Two shapes: a GitHub-flavoured markdown table (default, human-readable) and
 * raw JSON (`--json`, machine-readable / commit-into-a-run-log). A missing
 * metric renders as `—`, never a fabricated 0 — the harness simply did not
 * surface it.
 */
import type { BenchResult } from "./runner.ts";

function cell(value: number | undefined, suffix = ""): string {
  return value === undefined ? "—" : `${value}${suffix}`;
}

/** A GitHub-flavoured markdown table of the run. */
export function toMarkdown(results: readonly BenchResult[]): string {
  const header = "| Harness | Task | TTFP (ms) | 1st resp (ms) | Wall (ms) | Tokens | Cost | OK |";
  const rule = "| --- | --- | ---: | ---: | ---: | ---: | ---: | :-: |";
  const rows = results.map((r) => {
    const cost = r.cost === undefined ? "—" : `$${r.cost}`;
    const ok = r.ok ? "ok" : `FAIL: ${r.error ?? ""}`.trim();
    return `| ${r.harness} | ${r.task} | ${cell(r.ttfpMs)} | ${cell(r.firstResponseMs)} | ${cell(r.wallMs)} | ${cell(r.tokens)} | ${cost} | ${ok} |`;
  });
  return [header, rule, ...rows].join("\n");
}

/** Pretty-printed JSON of the run. */
export function toJson(results: readonly BenchResult[]): string {
  return JSON.stringify(results, null, 2);
}
