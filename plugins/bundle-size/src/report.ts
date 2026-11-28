import {
  budgets,
  bytesText,
  compare,
  duplicates,
  findingText,
  largest,
  share,
  signed,
  signedPercent,
  type Baseline,
  type Comparison,
  type Duplicate,
  type Finding,
} from "./analysis.ts";
import type { Configuration } from "./config.ts";
import type { Bundle } from "./sources.ts";

/** Everything the tool and the panel say about one build. */
export interface Analysis {
  readonly bundle: Bundle;
  readonly baseline: Baseline | undefined;
  readonly comparison: Comparison | undefined;
  readonly findings: readonly Finding[];
  readonly duplicates: readonly Duplicate[];
}

export function analyse(
  bundle: Bundle,
  baseline: Baseline | undefined,
  config: Configuration,
  workspace: string,
): Analysis {
  const comparison = baseline ? compare(bundle, baseline) : undefined;
  return {
    bundle,
    baseline,
    comparison,
    findings: budgets(bundle, comparison, config),
    duplicates: duplicates(bundle, workspace),
  };
}

/** What the host frame (64 KiB) leaves for one answer. */
const TEXT_BUDGET = 52_000;

/** Lines cut from the end until they fit one host frame. */
export function fit(lines: string[]): { text: string; truncated: boolean } {
  let kept = lines;
  let truncated = false;
  while (Buffer.byteLength(JSON.stringify(kept.join("\n"))) > TEXT_BUDGET) {
    kept = kept.slice(0, Math.floor(kept.length * 0.8));
    truncated = true;
  }
  return { text: kept.join("\n"), truncated };
}

/** A size with its change since the baseline, when there is one: `1.2 MiB (+3.0 KiB)`. */
export function withDelta(
  value: number | undefined,
  delta: number | undefined,
  config: Configuration,
) {
  if (value === undefined) return "not measured";
  const text = bytesText(value, config.units);
  return delta === undefined || delta === 0 ? text : `${text} (${signed(delta, config.units)})`;
}

export const over = (analysis: Analysis) => analysis.findings.some((finding) => finding.over);

/** The change of one module as a word: `new`, `removed`, or the signed size. */
export function changeText(before: number, after: number, config: Configuration): string {
  if (before === 0) return `new, ${bytesText(after, config.units)}`;
  if (after === 0) return `removed, was ${bytesText(before, config.units)}`;
  return `${signed(after - before, config.units)}, now ${bytesText(after, config.units)}`;
}

/** The whole report as text, for the tool. `top` rows per list. */
export function reportLines(analysis: Analysis, config: Configuration, top: number): string[] {
  const { bundle, comparison, findings } = analysis;
  const u = config.units;
  const lines = [
    `${bundle.source} (${bundle.format}): ${bundle.modules.length} modules, ${bundle.outputs.length} files`,
    `Total ${withDelta(bundle.total, comparison?.total, config)}`,
    `Gzip ${withDelta(bundle.gzip, comparison?.gzip, config)}`,
    `Brotli ${withDelta(bundle.brotli, comparison?.brotli, config)}`,
  ];
  if (comparison)
    lines.push(
      `Against the baseline of ${analysis.baseline?.source ?? ""}: total ${signedPercent(comparison.permille)}`,
    );
  else lines.push("No baseline saved: save one in the /bundle panel to see changes.");
  if (findings.length > 0) lines.push("Budgets:", ...findings.map((f) => `  ${findingText(f, u)}`));
  lines.push(
    `Largest modules (${Math.min(top, bundle.modules.length)} of ${bundle.modules.length}):`,
  );
  for (const module of largest(bundle, top))
    lines.push(
      `  ${bytesText(module.bytes, u)}  ${share(module.bytes, bundle.total)}  ${module.path}`,
    );
  lines.push(`Duplicated packages (${analysis.duplicates.length}):`);
  if (analysis.duplicates.length === 0) lines.push("  none");
  for (const dup of analysis.duplicates.slice(0, top))
    lines.push(
      `  ${dup.name}  ${dup.copies} copies (${dup.versions})  ${bytesText(dup.wasted, u)} wasted`,
    );
  if (comparison) {
    lines.push(`Changed modules (${comparison.changes.length}):`);
    if (comparison.changes.length === 0) lines.push("  none");
    for (const change of comparison.changes.slice(0, top))
      lines.push(`  ${change.path}  ${changeText(change.before, change.after, config)}`);
  }
  lines.push("Output files:");
  for (const file of bundle.outputs.toSorted((a, b) => b.bytes - a.bytes).slice(0, top))
    lines.push(
      `  ${file.name}  ${bytesText(file.bytes, u)}${file.gzip === undefined ? "" : `  gzip ${bytesText(file.gzip, u)}`}${file.brotli === undefined ? "" : `  brotli ${bytesText(file.brotli, u)}`}`,
    );
  return lines;
}
