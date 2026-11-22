export interface CodeBlock {
  /** Lowercased first word of the info string; empty when absent. */
  readonly language: string;
  readonly code: string;
}

const OPENING = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/u;

const closes = (line: string, marker: string): boolean => {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === (marker[0] ?? "`").repeat(trimmed.length);
};

/** The closed fenced blocks of a markdown text, in order; an unclosed fence (still streaming) is prose. */
export function codeBlocks(source: string): readonly CodeBlock[] {
  const lines = source.split("\n");
  const blocks: CodeBlock[] = [];
  for (let cursor = 0; cursor < lines.length; cursor++) {
    const opening = OPENING.exec(lines[cursor] ?? "");
    const marker = opening?.[1];
    if (marker === undefined) continue;
    let end = cursor + 1;
    while (end < lines.length && !closes(lines[end] ?? "", marker)) end++;
    if (end >= lines.length) continue;
    blocks.push({
      language: (opening?.[2] ?? "").toLowerCase(),
      code: lines.slice(cursor + 1, end).join("\n"),
    });
    cursor = end;
  }
  return blocks;
}
