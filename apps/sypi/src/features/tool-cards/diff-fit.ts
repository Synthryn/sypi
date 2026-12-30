import { fitCells } from "../../text/graphemes.ts";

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
      return `${mark}${fitCells(line.slice(1), columns)}`;
    })
    .join("\n");
}

/** Characters of one drawn text: SyTUI refuses a frame that holds a text over 64 KiB. */
const PIECE = 8_000;
/** Before each later part of a line laid out as several rows, so none reads as a line of its own. */
export const GOES_ON = "\u27E8line goes on\u27E9 ";

/**
 * The patch with each code line over {@link PIECE} characters laid out as several rows, the later
 * ones marked as its continuation: such a line would fail the whole frame. The hunk headers count
 * the added rows, so line numbers after it are too high.
 */
export function splitOverlong(patch: string): string {
  const lines = patch.split("\n");
  if (!lines.some((line) => line.length > PIECE)) return patch;
  const out: string[] = [];
  let header = -1;
  const more = { before: 0, after: 0 };
  const close = (): void => {
    const [, oldStart, oldCount = "1", newStart, newCount = "1"] =
      HUNK.exec(out[header] ?? "") ?? [];
    if (oldStart !== undefined)
      out[header] =
        `@@ -${oldStart},${Number(oldCount) + more.before} +${newStart},${Number(newCount) + more.after} @@`;
    more.before = more.after = 0;
  };
  for (const line of lines) {
    if (HUNK.test(line)) {
      close();
      header = out.push(line) - 1;
      continue;
    }
    if (line.length <= PIECE || header < 0) {
      out.push(line);
      continue;
    }
    const mark = line[0] ?? " ";
    const code = line.slice(1);
    for (let at = 0; at < code.length;) {
      // Never between the two halves of one character.
      const end = at + PIECE + (/[\uD800-\uDBFF]/u.test(code[at + PIECE - 1] ?? "") ? 1 : 0);
      out.push(`${mark}${at === 0 ? "" : GOES_ON}${code.slice(at, end)}`);
      if (at > 0 && mark !== "+") more.before += 1;
      if (at > 0 && mark !== "-") more.after += 1;
      at = end;
    }
  }
  close();
  return out.join("\n");
}
