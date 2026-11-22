const HEADER = /^@@ -\d+(?:,\d+)? \+\d+(?:,(\d+))? @@/u;

/**
 * The new-side text of each hunk of a patch, without markers, gutters or the removed lines. A
 * hunk header says how many new-side lines it holds, so a following file's text is never taken.
 */
export function newHunkSources(patch: string): readonly string[] {
  const lines = patch.split("\n");
  const sources: string[] = [];
  for (let start = 0; start < lines.length; start++) {
    const header = HEADER.exec(lines[start] ?? "");
    if (header === null) continue;
    const remaining = header[1] === undefined ? 1 : Number(header[1]);
    const source: string[] = [];
    for (let i = start + 1; i < lines.length && source.length < remaining; i++) {
      const line = lines[i] ?? "";
      if (HEADER.test(line) || line.startsWith("diff ")) break;
      if (line.startsWith("+") || line.startsWith(" ")) source.push(line.slice(1));
    }
    sources.push(source.join("\n"));
  }
  return sources;
}
