import { wrapRows } from "../presentation/text-wrap.ts";

export type DiffCardKind = "added" | "removed" | "context" | "hunk";

/** One physical row of a diff card; `number` is set on the first row of a wrapped line only. */
export interface DiffCardRow {
  readonly kind: DiffCardKind;
  readonly number?: number;
  readonly text: string;
}

export interface DiffCardModel {
  /** The new-side path from the patch header; `diff` when the patch names none. */
  readonly file: string;
  readonly added: number;
  readonly removed: number;
  readonly rows: readonly DiffCardRow[];
  /** Patch lines dropped past the row budget. */
  readonly hidden: number;
  /** Digits of the widest line number. */
  readonly gutter: number;
}

/** A transcript stays bounded: very large patches show their head and the original stays copyable. */
export const DIFF_CARD_MAX_ROWS = 120;
/** Cells a row spends on the marker column (`+ `). */
export const DIFF_MARKER_CELLS = 2;

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

function headerPath(line: string, prefix: string): string | undefined {
  const path = (line.slice(prefix.length).split("\t")[0] ?? "").trim();
  return path === "" || path === "/dev/null" ? undefined : path.replace(/^[ab]\//u, "");
}

/**
 * Lays a unified patch out as card rows wrapped at `columns` (gutter, marker and text together).
 * `numbers: false` drops the line-number gutter, as the Minimal look has none.
 */
export function diffCardModel(patch: string, columns: number, numbers: boolean): DiffCardModel {
  let file: string | undefined;
  let oldFile: string | undefined;
  let added = 0;
  let removed = 0;
  let oldNumber = 0;
  let newNumber = 0;
  let inHunk = false;
  let hunks = 0;
  let widest = 0;
  const lines: { kind: DiffCardKind; number?: number; text: string }[] = [];
  for (const line of patch.split("\n")) {
    const hunk = HUNK.exec(line);
    if (hunk) {
      inHunk = true;
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      // The first hunk's header is the card's own; later ones separate changes.
      if (hunks++ > 0) lines.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("diff ")) inHunk = false;
    if (!inHunk) {
      if (line.startsWith("+++ ")) file ??= headerPath(line, "+++ ");
      else if (line.startsWith("--- ")) oldFile ??= headerPath(line, "--- ");
      continue;
    }
    if (line.startsWith("\\")) continue;
    const text = line.slice(1).replaceAll("\t", "  ");
    if (line.startsWith("+")) {
      added += 1;
      widest = Math.max(widest, newNumber);
      lines.push({ kind: "added", number: newNumber++, text });
    } else if (line.startsWith("-")) {
      removed += 1;
      widest = Math.max(widest, oldNumber);
      lines.push({ kind: "removed", number: oldNumber++, text });
    } else {
      widest = Math.max(widest, newNumber);
      oldNumber += 1;
      lines.push({ kind: "context", number: newNumber++, text });
    }
  }
  const gutter = numbers ? Math.max(2, String(widest).length) : 0;
  // A gutter is its digits between two padding cells.
  const width = Math.max(1, columns - DIFF_MARKER_CELLS - (numbers ? gutter + 2 : 0));
  const rows: DiffCardRow[] = [];
  let hidden = 0;
  for (const line of lines) {
    if (rows.length >= DIFF_CARD_MAX_ROWS) {
      hidden += 1;
      continue;
    }
    const chunks = line.kind === "hunk" ? [line.text] : wrapRows(line.text, width);
    chunks.forEach((text, index) =>
      rows.push({
        kind: line.kind,
        ...(index === 0 && line.number !== undefined ? { number: line.number } : {}),
        text,
      }),
    );
  }
  return { file: file ?? oldFile ?? "diff", added, removed, rows, hidden, gutter };
}
