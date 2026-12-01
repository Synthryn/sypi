/** A page's content as the panel draws it: Markdown text, code and tables kept apart. */
export type Segment =
  | { kind: "text"; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "table"; header: boolean; columns: string[]; rows: string[][] };

const cell = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
/** The Markdown a model reads. */
export function toMarkdown(segments: readonly Segment[]): string {
  return segments
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      if (segment.kind === "code") return `\`\`\`${segment.language}\n${segment.text}\n\`\`\``;
      const line = (row: readonly string[]) => `| ${row.map(cell).join(" | ")} |`;
      return [
        line(segment.columns),
        line(segment.columns.map(() => "---")),
        ...segment.rows.map(line),
      ].join("\n");
    })
    .join("\n\n");
}

/** Collects blocks in order; text between code blocks and tables is merged into one segment. */
export class Out {
  readonly segments: Segment[] = [];
  text(markdown: string) {
    if (markdown.trim() === "") return;
    const last = this.segments.at(-1);
    if (last?.kind === "text") last.text += `\n\n${markdown}`;
    else this.segments.push({ kind: "text", text: markdown });
  }
  apart(segment: Segment) {
    this.segments.push(segment);
  }
  markdown(): string {
    return toMarkdown(this.segments);
  }
}

/** Markdown as a quote. */
export const quote = (markdown: string): string =>
  markdown
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
/** A table cell: the blocks of a sub-collector on one line. */
export const joinLines = (markdown: string): string =>
  markdown.replaceAll(/\s*\n+\s*/gu, " ").trim();

/** The panel labels Confluence's info boxes carry. */
export const PANELS: Readonly<Record<string, string>> = {
  info: "Info",
  note: "Note",
  warning: "Warning",
  tip: "Tip",
  success: "Success",
  error: "Error",
  panel: "Panel",
};
export const placeholder = (name: string): string =>
  `[Unsupported Confluence macro: ${name || "unknown"}]`;
