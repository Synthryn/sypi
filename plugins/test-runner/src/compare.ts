/** Cells of the line-matching table; a bigger comparison is shown as one replaced block instead. */
const MAX_CELLS = 1_000_000;

export interface Comparison {
  readonly expected: string;
  readonly actual: string;
}

/**
 * The two sides of a failed equality as an assertion library words them: chai/vitest
 * (`expected A to deeply equal B`), jest (`Expected: B` / `Received: A`), pytest (`assert A == B`), and
 * the `got X, want Y` of Go. By convention the left of `assert a == b` and the first of chai are
 * the actual value. Undefined when the message holds no comparison.
 */
export function comparisonOf(message: string): Comparison | undefined {
  const jest = /^\s*Expected(?: [^:\n]*)?:\s*(.+)\n\s*Received(?: [^:\n]*)?:\s*(.+)$/mu.exec(
    message,
  );
  if (jest) return { expected: (jest[1] ?? "").trim(), actual: (jest[2] ?? "").trim() };
  const chai =
    /(?:^|\n)(?:AssertionError: )?expected (.+?) to (?:not )?(?:deeply |strictly |loosely )?(?:equal|be|eql|deep equal|strictly equal|match|include|contain)\s+(.+?)(?: \/\/ .*)?(?:\n|$)/u.exec(
      message,
    );
  if (chai) return { expected: (chai[2] ?? "").trim(), actual: (chai[1] ?? "").trim() };
  const py = /^(?:AssertionError: )?assert (.+?) == (.+?)(?:\n|$)/mu.exec(message);
  if (py) return { expected: (py[2] ?? "").trim(), actual: (py[1] ?? "").trim() };
  const go = /\bgot:?\s+(.+?),?\s+want:?\s+(.+?)\s*$/mu.exec(message);
  if (go) return { expected: (go[2] ?? "").trim(), actual: (go[1] ?? "").trim() };
  const testify = /^\s*expected\s*:\s*(.+)\n\s*actual\s*:\s*(.+)$/mu.exec(message);
  if (testify) return { expected: (testify[1] ?? "").trim(), actual: (testify[2] ?? "").trim() };
  return undefined;
}

type Op = { readonly op: " " | "-" | "+"; readonly line: string };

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

/**
 * Expected against actual as lines marked `-` (expected only) and `+` (actual only), with
 * `context` unchanged lines around the changes. Empty when the two are equal.
 */
export function lineDiff(expected: string, actual: string, context = 2): string {
  const ops = script(expected.split("\n"), actual.split("\n"));
  const keep = new Set<number>();
  ops.forEach((op, at) => {
    if (op.op === " ") return;
    for (let k = Math.max(0, at - context); k <= Math.min(ops.length - 1, at + context); k++)
      keep.add(k);
  });
  if (keep.size === 0) return "";
  const out: string[] = [];
  let last = -1;
  for (const at of [...keep].toSorted((a, b) => a - b)) {
    if (last >= 0 && at > last + 1) out.push("  …");
    const { op, line } = ops[at] as Op;
    out.push(`${op} ${line}`);
    last = at;
  }
  return out.join("\n");
}
