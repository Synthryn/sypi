import { graphemeMetrics } from "@sytui/controllers";

export type DiffMode = "unified" | "side-by-side";

/** Offsets always address patch lines, never paired display rows. */
export function diffLayout(columns: number, rows: number, preferSplit = true) {
  const mode: DiffMode = preferSplit && columns >= 120 ? "side-by-side" : "unified";
  return {
    mode,
    pageSize: Math.max(1, Math.min(80, rows - 16)),
    contentColumns: Math.max(1, (mode === "side-by-side" ? Math.floor(columns / 2) : columns) - 18),
  };
}

/** Horizontal offsets and their bound use terminal cells, not UTF-16 units. */
export function diffPageWidth(lines: readonly string[], offset: number, pageSize: number): number {
  let widest = 0;
  for (let index = offset; index < Math.min(lines.length, offset + pageSize); index++) {
    const line = lines[index];
    if (line === undefined) continue;
    let cells = 0;
    for (const width of graphemeMetrics(line).widths) cells += width;
    widest = Math.max(widest, cells);
  }
  return widest;
}

export function diffHunks(lines: readonly string[]): number[] {
  return lines.flatMap((line, index) =>
    /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/u.test(line) ? [index] : [],
  );
}

export function adjacentHunk(hunks: readonly number[], offset: number, direction: -1 | 1): number {
  return (
    (direction === 1
      ? hunks.find((line) => line > offset)
      : hunks.findLast((line) => line < offset)) ?? offset
  );
}

/** Copy only the new-side fragment of this hunk, not an invented complete file. */
export function newHunkSource(
  lines: readonly string[],
  hunks: readonly number[],
  offset: number,
): string | undefined {
  const start = hunks.findLast((line) => line <= offset);
  if (start === undefined) return undefined;
  const end = hunks.find((line) => line > start) ?? lines.length;
  const header = lines[start];
  if (header === undefined) return undefined;
  const count = /^@@ -\d+(?:,\d+)? \+\d+(?:,(\d+))? @@/u.exec(header);
  const remaining = count?.[1] === undefined ? 1 : Number(count[1]);
  const source: string[] = [];
  for (let index = start + 1; index < end && source.length < remaining; index++) {
    const line = lines[index];
    if (line === undefined) break;
    if (line.startsWith("diff ")) break;
    if (line.startsWith("+") || line.startsWith(" ")) source.push(line.slice(1));
  }
  return source.join("\n");
}

/** Use SyTUI's grapheme/cell metrics; horizontal paging never splits a grapheme. */
export function diffLineWindow(line: string, left: number, columns: number): string {
  const marker = /^(?:@@.*?@@|--- |\+\+\+ |[ +-])/u.exec(line)?.[0] ?? "";
  const text = line.slice(marker.length);
  const metrics = graphemeMetrics(text);
  let cell = 0;
  let start = 0;
  let end = text.length;
  for (const [index, width] of metrics.widths.entries()) {
    if (cell + width <= left) start = metrics.boundaries[index + 1] ?? text.length;
    if (cell + width > left + columns) {
      end = metrics.boundaries[index] ?? text.length;
      break;
    }
    cell += width;
  }
  return marker + text.slice(start, end);
}
