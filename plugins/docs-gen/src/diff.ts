type Op = { kind: " " | "-" | "+"; text: string };

/** Largest table (old lines times new lines) the exact comparison builds. */
const TABLE = 4_000_000;

/** The lines that differ, as `-` and `+` lines in order, with the equal ones kept as context. */
function operations(a: readonly string[], b: readonly string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail += 1;
  const old = a.slice(head, a.length - tail);
  const now = b.slice(head, b.length - tail);
  const ops: Op[] = a.slice(0, head).map((text) => ({ kind: " ", text }));
  if (old.length * now.length > TABLE)
    ops.push(
      ...old.map((text): Op => ({ kind: "-", text })),
      ...now.map((text): Op => ({ kind: "+", text })),
    );
  else {
    const width = now.length + 1;
    const common = new Uint32Array((old.length + 1) * width);
    for (let i = old.length - 1; i >= 0; i--)
      for (let j = now.length - 1; j >= 0; j--)
        common[i * width + j] =
          old[i] === now[j]
            ? (common[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(common[(i + 1) * width + j] ?? 0, common[i * width + j + 1] ?? 0);
    let i = 0;
    let j = 0;
    while (i < old.length || j < now.length)
      if (i < old.length && j < now.length && old[i] === now[j]) {
        ops.push({ kind: " ", text: old[i] as string });
        i += 1;
        j += 1;
      } else if (
        j < now.length &&
        (i === old.length || (common[i * width + j + 1] ?? 0) > (common[(i + 1) * width + j] ?? 0))
      ) {
        ops.push({ kind: "+", text: now[j] as string });
        j += 1;
      } else {
        ops.push({ kind: "-", text: old[i] as string });
        i += 1;
      }
  }
  ops.push(...a.slice(a.length - tail).map((text): Op => ({ kind: " ", text })));
  return ops;
}

/** A unified diff of two texts with `context` unchanged lines around each change; empty when equal. */
export function unified(before: string, after: string, context: number, limit: number): string {
  if (before === after) return "";
  const ops = operations(before.split("\n"), after.split("\n"));
  const keep = Array.from({ length: ops.length }, () => false);
  ops.forEach((op, at) => {
    if (op.kind === " ") return;
    for (let k = Math.max(0, at - context); k <= Math.min(ops.length - 1, at + context); k++)
      keep[k] = true;
  });
  const lines: string[] = [];
  let oldLine = 1;
  let newLine = 1;
  let at = 0;
  while (at < ops.length) {
    if (!keep[at]) {
      const op = ops[at] as Op;
      oldLine += op.kind === "+" ? 0 : 1;
      newLine += op.kind === "-" ? 0 : 1;
      at += 1;
      continue;
    }
    let end = at;
    while (end < ops.length && keep[end]) end += 1;
    const hunk = ops.slice(at, end);
    const oldCount = hunk.filter((op) => op.kind !== "+").length;
    const newCount = hunk.filter((op) => op.kind !== "-").length;
    lines.push(`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@`);
    for (const op of hunk) lines.push(`${op.kind}${op.text}`);
    oldLine += oldCount;
    newLine += newCount;
    at = end;
  }
  let out = "";
  for (const line of lines) {
    if (out.length + line.length + 1 > limit) return `${out}… (the preview is cut)`;
    out += `${line}\n`;
  }
  return out.trimEnd();
}
