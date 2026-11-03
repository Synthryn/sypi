/** A closed fenced block, or the prose around it. Unclosed fences stay prose so streaming text keeps its own markdown handling. */
export type MarkdownSegment =
  | { readonly kind: "markdown"; readonly text: string }
  | {
      readonly kind: "code";
      /** Lowercased first word of the info string; empty when absent. */
      readonly language: string;
      readonly code: string;
      /** Position among the fenced blocks of the source, from zero. */
      readonly index: number;
    };

const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/u;

function closesFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === (marker[0] ?? "`").repeat(trimmed.length);
}

/** Splits markdown into prose and closed fenced code blocks, in order. */
export function splitMarkdownBlocks(source: string): readonly MarkdownSegment[] {
  const lines = source.split("\n");
  const segments: MarkdownSegment[] = [];
  let prose: string[] = [];
  let index = 0;
  const flush = (): void => {
    const text = prose.join("\n");
    if (text.trim().length > 0) segments.push({ kind: "markdown", text });
    prose = [];
  };
  for (let cursor = 0; cursor < lines.length; cursor++) {
    const line = lines[cursor] ?? "";
    const opening = OPENING_FENCE.exec(line);
    const marker = opening?.[1];
    if (marker !== undefined) {
      let end = cursor + 1;
      while (end < lines.length && !closesFence(lines[end] ?? "", marker)) end++;
      if (end < lines.length) {
        flush();
        segments.push({
          kind: "code",
          language: (opening?.[2] ?? "").toLowerCase(),
          code: lines.slice(cursor + 1, end).join("\n"),
          index: index++,
        });
        cursor = end;
        continue;
      }
    }
    prose.push(line);
  }
  flush();
  return segments;
}

/** The code of the `index`-th fenced block, as the reader copies it. */
export function codeBlockAt(source: string, index: number): string | undefined {
  for (const segment of splitMarkdownBlocks(source))
    if (segment.kind === "code" && segment.index === index) return segment.code;
  return undefined;
}

/** A unified patch the Diff surface can lay out: it needs hunk headers. */
export function isUnifiedPatch(language: string, code: string): boolean {
  return (language === "diff" || language === "patch") && /^@@ /mu.test(code);
}
