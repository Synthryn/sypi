const CONTEXT = 3;
/** Past this many lines on either side the diff would cost more than it tells; show a notice instead. */
const MAX_LINES = 2000;

/** A unified-style diff (`+`, `-`, space) of two texts by longest common subsequence, with hunks of 3 lines of context. */
export function diffLines(before: string, after: string): string {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length > MAX_LINES || b.length > MAX_LINES)
    return `@@ file too large to diff: ${a.length} lines became ${b.length} @@`;
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
  const rows: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push(` ${a[i++]}`);
      j++;
    } else if (
      j >= b.length ||
      (i < a.length && (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
    )
      rows.push(`-${a[i++]}`);
    else rows.push(`+${b[j++]}`);
  }
  const keep = rows.map((_row, index) =>
    rows.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((near) => near[0] !== " "),
  );
  const out: string[] = [];
  rows.forEach((row, index) => {
    if (keep[index]) out.push(row);
    else if (out.at(-1) !== "@@") out.push("@@");
  });
  return out
    .filter((row, index) => !(row === "@@" && (index === 0 || index === out.length - 1)))
    .join("\n");
}
