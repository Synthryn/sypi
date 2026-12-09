/** A markdown table whose labels and one column of numbers can be drawn as a bar chart. */
export interface TableChart {
  readonly title: string;
  readonly points: readonly {
    readonly id: string;
    readonly label: string;
    readonly value: number;
  }[];
}

/** Prose around the tables it charts: each chart follows the text up to the end of its table. */
export type TablePiece =
  | { readonly kind: "prose"; readonly text: string }
  | { readonly kind: "chart"; readonly chart: TableChart };

const SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/u;
const NUMBER = /^[-+]?[$€£]?\s*\d[\d,]*(\.\d+)?\s*(%|[kKmMbB]|[a-zA-Zµ/]{1,4})?$/u;

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/gu, "")
    .split("|")
    .map((cell) => cell.trim().replace(/[*_`]/gu, ""));

const numberOf = (cell: string): number | undefined => {
  if (!NUMBER.test(cell)) return undefined;
  const value = Number(cell.replace(/[^\d.+-]/gu, ""));
  return Number.isFinite(value) ? value : undefined;
};

/** The first all-numeric column after the label column, or nothing when the table says no chart. */
function chartOf(header: string[], rows: string[][], maxRows: number): TableChart | undefined {
  if (rows.length < 2 || rows.length > maxRows) return undefined;
  const width = header.length;
  if (width < 2 || rows.some((row) => row.length !== width)) return undefined;
  for (let column = 1; column < width; column++) {
    const values = rows.map((row) => numberOf(row[column] ?? ""));
    if (!values.every((value): value is number => value !== undefined)) continue;
    if (values.every((value) => value === values[0])) return undefined;
    return {
      title: header[column] ?? "",
      points: rows.map((row, at) => ({
        id: String(at),
        label: row[0] ?? "",
        value: values[at] ?? 0,
      })),
    };
  }
  return undefined;
}

/**
 * Cuts prose after every chartable table. Tables inside no fence only: callers pass prose, which
 * fenced blocks were already cut from. shortcut: the first numeric column only, bars only; add a
 * column choice or series when someone asks for more.
 */
export function chartTables(text: string, maxRows: number): readonly TablePiece[] {
  const lines = text.split("\n");
  const pieces: TablePiece[] = [];
  let from = 0;
  for (let at = 0; at + 1 < lines.length; at++) {
    const head = lines[at] ?? "";
    if (
      !head.includes("|") ||
      !SEPARATOR.test(lines[at + 1] ?? "") ||
      !lines[at + 1]?.includes("-")
    )
      continue;
    let end = at + 2;
    while (end < lines.length && (lines[end] ?? "").includes("|") && lines[end]?.trim() !== "")
      end++;
    const chart = chartOf(cells(head), lines.slice(at + 2, end).map(cells), maxRows);
    if (chart !== undefined) {
      pieces.push({ kind: "prose", text: lines.slice(from, end).join("\n") });
      pieces.push({ kind: "chart", chart });
      from = end;
    }
    at = end - 1;
  }
  if (from === 0) return [{ kind: "prose", text }];
  const rest = lines.slice(from).join("\n");
  if (rest.trim() !== "") pieces.push({ kind: "prose", text: rest });
  return pieces;
}
