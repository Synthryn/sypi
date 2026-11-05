import { loadNativeTextWrap } from "@sytui/host-node";
import type { TextWrapProvider } from "@sytui/jsx";

const WINDOW_ROWS = 1_024;
let provider: TextWrapProvider | undefined;

/** The native engine's wrapping; SyPi never wraps text in JavaScript. */
function textWrap(): TextWrapProvider {
  provider ??= loadNativeTextWrap();
  if (!provider) throw new Error("SyPi needs the SyTUI native text wrapping");
  return provider;
}

/** The physical rows `text` occupies at `columns`; empty text occupies one row. */
export function wrapRows(text: string, columns: number): readonly string[] {
  const wrap = textWrap();
  const request = { text, columns: Math.max(1, columns) };
  const rows: string[] = [];
  for (let firstRow = 0; ; firstRow += WINDOW_ROWS) {
    const window = wrap.window({ ...request, firstRow, rowLimit: WINDOW_ROWS });
    for (const row of window.rows) rows.push(row.text);
    if (firstRow + WINDOW_ROWS >= window.totalRows) return rows;
  }
}

/** The number of physical rows `text` occupies at `columns`. */
export function wrapRowCount(text: string, columns: number): number {
  return textWrap().rowCount({ text, columns: Math.max(1, columns) });
}
