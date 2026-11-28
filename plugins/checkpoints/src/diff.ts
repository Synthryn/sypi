export interface Diff {
  /** Hunks as text lines: `@@ -a,b +c,d @@`, then ` `, `-` and `+` lines. */
  readonly lines: readonly string[];
  readonly added: number;
  readonly removed: number;
  /** True when `lines` stops before the whole change. */
  readonly truncated: boolean;
}

type Op = { readonly t: " " | "-" | "+"; readonly s: string };
const CONTEXT = 2;
/** Cells of the line-matching table; a bigger changed region is shown as one replacement. */
const MAX_CELLS = 4_000_000;

function script(a: readonly string[], b: readonly string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const ops: Op[] = a.slice(0, head).map((s) => ({ t: " ", s }));
  if ((x.length + 1) * (y.length + 1) > MAX_CELLS)
    ops.push(...x.map((s): Op => ({ t: "-", s })), ...y.map((s): Op => ({ t: "+", s })));
  else {
    const width = y.length + 1;
    const table = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        table[i * width + j] =
          x[i] === y[j]
            ? (table[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        ops.push({ t: " ", s: x[i] as string });
        i++;
        j++;
      } else if (
        j >= y.length ||
        (i < x.length && (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
      )
        ops.push({ t: "-", s: x[i++] as string });
      else ops.push({ t: "+", s: y[j++] as string });
    }
  }
  ops.push(...a.slice(a.length - tail).map((s): Op => ({ t: " ", s })));
  return ops;
}

const split = (text: string) => (text === "" ? [] : text.replace(/\n$/u, "").split("\n"));

/** A unified diff of two texts, at most `maxLines` lines long. */
export function diffText(before: string, after: string, maxLines: number): Diff {
  const ops = script(split(before), split(after));
  const added = ops.filter((op) => op.t === "+").length;
  const removed = ops.filter((op) => op.t === "-").length;
  const keep = ops.map(() => false);
  ops.forEach((op, at) => {
    if (op.t === " ") return;
    for (let k = Math.max(0, at - CONTEXT); k <= Math.min(ops.length - 1, at + CONTEXT); k++)
      keep[k] = true;
  });
  const lines: string[] = [];
  let oldLine = 1;
  let newLine = 1;
  let at = 0;
  while (at < ops.length) {
    if (!keep[at]) {
      const op = ops[at] as Op;
      if (op.t !== "+") oldLine++;
      if (op.t !== "-") newLine++;
      at++;
      continue;
    }
    let end = at;
    while (end < ops.length && keep[end]) end++;
    const hunk = ops.slice(at, end);
    const oldCount = hunk.filter((op) => op.t !== "+").length;
    const newCount = hunk.filter((op) => op.t !== "-").length;
    lines.push(`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@`);
    for (const op of hunk) lines.push(`${op.t}${op.s}`);
    oldLine += oldCount;
    newLine += newCount;
    at = end;
  }
  return {
    lines: lines.slice(0, maxLines),
    added,
    removed,
    truncated: lines.length > maxLines,
  };
}
