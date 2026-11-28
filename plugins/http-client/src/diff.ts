export interface LineDiff {
  /** A unified diff (empty when the texts are equal). */
  readonly patch: string;
  readonly added: number;
  readonly removed: number;
  /** True when the texts were cut to `maxLines` lines before comparing. */
  readonly cut: boolean;
}

type Op = { readonly sign: " " | "-" | "+"; readonly line: string };

/** A line diff with `context` unchanged lines around each change; texts are compared over their first `maxLines` lines. */
export function lineDiff(
  before: string,
  after: string,
  labels: readonly [string, string],
  context = 3,
  maxLines = 400,
): LineDiff {
  const left = before.split("\n");
  const right = after.split("\n");
  const cut = left.length > maxLines || right.length > maxLines;
  const a = left.slice(0, maxLines);
  const b = right.slice(0, maxLines);
  // Longest common subsequence table, filled from the ends so the walk below reads it forwards.
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ sign: " ", line: a[i++] as string });
      j++;
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number))
      ops.push({ sign: "-", line: a[i++] as string });
    else ops.push({ sign: "+", line: b[j++] as string });
  }
  while (i < a.length) ops.push({ sign: "-", line: a[i++] as string });
  while (j < b.length) ops.push({ sign: "+", line: b[j++] as string });
  const added = ops.filter((op) => op.sign === "+").length;
  const removed = ops.filter((op) => op.sign === "-").length;
  if (added + removed === 0) return { patch: "", added, removed, cut };
  const keep = ops.map(
    (op, at) =>
      op.sign !== " " ||
      ops.slice(Math.max(0, at - context), at + context + 1).some((near) => near.sign !== " "),
  );
  const out = [`--- ${labels[0]}`, `+++ ${labels[1]}`];
  let leftAt = 1;
  let rightAt = 1;
  for (let at = 0; at < ops.length;) {
    if (!keep[at]) {
      at++;
      leftAt++;
      rightAt++;
      continue;
    }
    let end = at;
    while (end < ops.length && keep[end]) end++;
    const hunk = ops.slice(at, end);
    const old = hunk.filter((op) => op.sign !== "+").length;
    const now = hunk.filter((op) => op.sign !== "-").length;
    out.push(`@@ -${leftAt},${old} +${rightAt},${now} @@`);
    for (const op of hunk) out.push(`${op.sign}${op.line}`);
    leftAt += old;
    rightAt += now;
    at = end;
  }
  return { patch: out.join("\n"), added, removed, cut };
}
