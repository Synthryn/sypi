/** A line without its newline; the last line of a file with no final newline carries this mark. */
const NO_EOL = "\u0001";
/** Cells of the line-matching table; a bigger change is shown as one replaced block instead. */
const MAX_CELLS = 2_000_000;

type Op = { readonly op: " " | "-" | "+"; readonly line: string };

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  else if (lines.length > 0) lines[lines.length - 1] += NO_EOL;
  return lines;
}

/** The edit script between two line lists: shared ends are trimmed, the middle is matched by LCS. */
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
  const middleA = a.slice(head, a.length - tail);
  const middleB = b.slice(head, b.length - tail);
  const ops: Op[] = a.slice(0, head).map((line) => ({ op: " ", line }));
  const [n, m] = [middleA.length, middleB.length];
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
    ops.push(...middleA.map((line): Op => ({ op: "-", line })));
    ops.push(...middleB.map((line): Op => ({ op: "+", line })));
  } else {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i * width + j] =
          middleA[i] === middleB[j]
            ? (table[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    let [i, j] = [0, 0];
    while (i < n || j < m) {
      if (i < n && j < m && middleA[i] === middleB[j]) {
        ops.push({ op: " ", line: middleA[i] ?? "" });
        i++;
        j++;
      } else if (
        j >= m ||
        (i < n && (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
      ) {
        ops.push({ op: "-", line: middleA[i] ?? "" });
        i++;
      } else {
        ops.push({ op: "+", line: middleB[j] ?? "" });
        j++;
      }
    }
  }
  ops.push(...a.slice(a.length - tail).map((line): Op => ({ op: " ", line })));
  return ops;
}

const shown = (line: string) =>
  line.endsWith(NO_EOL) ? [line.slice(0, -1), "\\ No newline at end of file"] : [line];

export interface Change {
  readonly diff: string;
  readonly added: number;
  readonly removed: number;
}

/** A git-style unified diff of one file's change with `context` unchanged lines around each hunk. */
export function unifiedDiff(path: string, before: string, after: string, context = 3): Change {
  const ops = script(linesOf(before), linesOf(after));
  const changed = ops.flatMap((op, at) => (op.op === " " ? [] : [at]));
  const [added, removed] = [
    ops.filter((o) => o.op === "+").length,
    ops.filter((o) => o.op === "-").length,
  ];
  if (changed.length === 0) return { diff: "", added, removed };
  const hunks: [number, number][] = [];
  for (const at of changed) {
    const [from, to] = [Math.max(0, at - context), Math.min(ops.length, at + context + 1)];
    const last = hunks.at(-1);
    if (last && from <= last[1]) last[1] = to;
    else hunks.push([from, to]);
  }
  const out = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  for (const [from, to] of hunks) {
    const slice = ops.slice(from, to);
    const [oldStart, newStart] = [
      ops.slice(0, from).filter((o) => o.op !== "+").length,
      ops.slice(0, from).filter((o) => o.op !== "-").length,
    ];
    const oldCount = slice.filter((o) => o.op !== "+").length;
    const newCount = slice.filter((o) => o.op !== "-").length;
    out.push(
      `@@ -${oldCount === 0 ? oldStart : oldStart + 1},${oldCount} +${newCount === 0 ? newStart : newStart + 1},${newCount} @@`,
    );
    for (const { op, line } of slice) {
      const [text, note] = shown(line);
      out.push(`${op}${text}`);
      if (note) out.push(note);
    }
  }
  return { diff: `${out.join("\n")}\n`, added, removed };
}
