import type { Configuration } from "./config.ts";
import { busiest, cycles, orphans, type Deps, type Focus } from "./graph.ts";

/** What one answer may weigh: the host frame is 64 KiB, the rest is envelope. */
export const TEXT_BUDGET = 52_000;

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

function side(
  title: string,
  level: ReadonlyMap<string, number>,
  sign: 1 | -1,
  cap: number,
  members: ReadonlyMap<string, number>,
): string[] {
  const files = [...level]
    .filter(([, step]) => Math.sign(step) === sign)
    .toSorted((a, b) => Math.abs(a[1]) - Math.abs(b[1]) || (a[0] < b[0] ? -1 : 1));
  const lines = [`${title} (${files.length}):`];
  if (files.length === 0) lines.push("  none");
  let shown = 0;
  let step = 0;
  for (const [file, at] of files) {
    if (shown >= cap) break;
    if (Math.abs(at) !== step) {
      step = Math.abs(at);
      lines.push(`  depth ${step}`);
    }
    lines.push(`    ${file}${members.has(file) ? "  (in a cycle)" : ""}`);
    shown += 1;
  }
  if (files.length > shown) lines.push(`  +${files.length - shown} more`);
  return lines;
}

/** One file's neighbourhood as indented text: what it imports, what imports it. */
export function focusLines(
  deps: Deps,
  view: Focus,
  direction: string,
  config: Configuration,
): string[] {
  const { members } = cycles(deps);
  const lines = [
    `${view.file}${members.has(view.file) ? "  (in an import cycle)" : ""}`,
    `${view.level.size - 1} files within reach, ${view.edges.length} imports between them`,
  ];
  if (direction !== "in") lines.push(...side("Imports", view.level, 1, config.listFiles, members));
  if (direction !== "out")
    lines.push(
      ...side(
        "Imported by (these may break if it changes)",
        view.level,
        -1,
        config.listFiles,
        members,
      ),
    );
  return lines;
}

/** The whole workspace in a few lines: size, cycles, most imported files, files nothing imports. */
export function overviewLines(deps: Deps, config: Configuration): string[] {
  const loops = cycles(deps).cycles;
  const lines = [
    `${deps.files.length} files, ${deps.edges} imports${deps.capped ? ` (stopped at the first ${config.maxFiles} files)` : ""}`,
    `Import cycles (${loops.length}):`,
  ];
  if (loops.length === 0) lines.push("  none");
  for (const loop of loops.slice(0, config.cycleRows))
    lines.push(
      `  ${loop.path.join(" -> ")}${loop.size > loop.path.length - 1 ? `  (${loop.size} files)` : ""}`,
    );
  lines.push("Most imported files:");
  for (const row of busiest(deps, config.topRows))
    lines.push(`  ${row.in} importers  ${row.file}  (imports ${row.out})`);
  const lone = orphans(deps, config.entryPoints);
  lines.push(`Files nothing imports (${lone.length}):`);
  for (const file of lone.slice(0, config.orphanRows)) lines.push(`  ${file}`);
  if (lone.length > config.orphanRows) lines.push(`  +${lone.length - config.orphanRows} more`);
  return lines;
}
