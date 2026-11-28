/** Largest file (in lines) the line diff aligns; beyond it every line is shown as replaced. */
const ALIGN = 1500;
const CONTEXT = 3;

interface Op {
  readonly tag: " " | "+" | "-";
  readonly line: string;
}

/** Common-subsequence alignment of two line lists. */
function align(a: readonly string[], b: readonly string[]): Op[] {
  if (a.length > ALIGN || b.length > ALIGN)
    return [
      ...a.map((line): Op => ({ tag: "-", line })),
      ...b.map((line): Op => ({ tag: "+", line })),
    ];
  const width = b.length + 1;
  // lcs[i * width + j]: length of the common subsequence of a[i..] and b[j..].
  const lcs = new Uint16Array((a.length + 1) * width);
  const at = (i: number, j: number) => lcs[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const left = a[i];
    const right = b[j];
    if (left !== undefined && left === right) {
      ops.push({ tag: " ", line: left });
      i++;
      j++;
    } else if (left !== undefined && (right === undefined || at(i + 1, j) >= at(i, j + 1))) {
      ops.push({ tag: "-", line: left });
      i++;
    } else if (right !== undefined) {
      ops.push({ tag: "+", line: right });
      j++;
    }
  }
  return ops;
}

const lines = (text: string) => text.replace(/\n$/u, "").split("\n");

/** A line diff of `before` against `after` with context (`before` undefined: all lines added). */
export function unified(
  before: string | undefined,
  after: string,
): { text: string; added: number; removed: number } {
  const ops = align(before === undefined ? [] : lines(before), lines(after));
  const keep = ops.map(() => false);
  ops.forEach((op, at) => {
    if (op.tag === " ") return;
    for (let k = Math.max(0, at - CONTEXT); k <= Math.min(ops.length - 1, at + CONTEXT); k++)
      keep[k] = true;
  });
  const out: string[] = [];
  let oldAt = 1;
  let newAt = 1;
  let at = 0;
  while (at < ops.length) {
    if (!keep[at]) {
      oldAt++;
      newAt++;
      at++;
      continue;
    }
    // One hunk: the run of kept ops, headed by where it starts in each file.
    let end = at;
    while (end < ops.length && keep[end]) end++;
    const run = ops.slice(at, end);
    const old = run.filter((op) => op.tag !== "+").length;
    const added = run.filter((op) => op.tag !== "-").length;
    out.push(`@@ -${oldAt},${old} +${newAt},${added} @@`);
    for (const op of run) out.push(`${op.tag}${op.line}`);
    oldAt += old;
    newAt += added;
    at = end;
  }
  return {
    text: out.join("\n"),
    added: ops.filter((op) => op.tag === "+").length,
    removed: ops.filter((op) => op.tag === "-").length,
  };
}
