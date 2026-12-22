export type Segment =
  | { kind: "text"; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "table"; header: boolean; columns: string[]; rows: string[][] };

const cell = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");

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

/** Pads short rows; the first row becomes the header only when every cell in it is a header cell. */
export function tableSegment(
  cells: readonly (readonly { head: boolean; text: string }[])[],
): Segment | undefined {
  if (cells.length === 0) return undefined;
  const width = Math.max(...cells.map((row) => row.length));
  const grid = cells.map((row) => [
    ...row.map((c) => c.text),
    ...Array<string>(width - row.length).fill(""),
  ]);
  const header = cells[0]?.length !== 0 && cells[0]?.every((c) => c.head) === true;
  const first = header ? (grid.shift() ?? []) : [];
  return {
    kind: "table",
    header,
    columns: header ? first : Array<string>(width).fill(""),
    rows: grid,
  };
}

export const quote = (markdown: string): string =>
  markdown
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
export const joinLines = (markdown: string): string =>
  markdown.replaceAll(/\s*\n+\s*/gu, " ").trim();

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
