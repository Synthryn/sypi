import { graphemes } from "../../text/graphemes.ts";

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** Widest line number the view's gutters must hold: the end of the last hunk on either side. */
function gutterWidth(lines: readonly string[]): number {
  let last = 1;
  for (const line of lines) {
    const hunk = HUNK.exec(line);
    if (hunk === null) continue;
    const [, oldStart, oldCount = "1", newStart, newCount = "1"] = hunk;
    last = Math.max(last, Number(oldStart) + Number(oldCount), Number(newStart) + Number(newCount));
  }
  return String(last).length;
}

/**
 * Columns left for code in a view `width` wide: the root's padding, then per drawn line the gutters
 * and the marker. Unified has two gutters; split draws two such sides next to each other.
 * shortcut: assumes one column per grapheme, so a line of wide glyphs may still clip at its end.
 */
export function codeColumns(width: number, split: boolean, patch: string): number {
  const gutter = gutterWidth(patch.split("\n")) + 1;
  const room = width - 2;
  return split ? Math.floor(room / 2) - gutter - 2 : room - 2 * gutter - 2;
}

/** The patch with every code line wider than `columns` cut to end in an ellipsis. */
export function ellipsize(patch: string, columns: number): string {
  if (columns < 2) return patch;
  let inHunk = false;
  return patch
    .split("\n")
    .map((line) => {
      if (line.startsWith("@@")) inHunk = true;
      else if (line.startsWith("diff ")) inHunk = false;
      const mark = line[0];
      if (mark !== "+" && mark !== "-" && mark !== " ") return line;
      if (!inHunk && (line.startsWith("+++") || line.startsWith("---"))) return line;
      const code = line.slice(1);
      if (code.length <= columns) return line;
      const cells = graphemes(code);
      return cells.length <= columns ? line : `${mark}${cells.slice(0, columns - 1).join("")}…`;
    })
    .join("\n");
}
