import type { ThemeChoice } from "./page.ts";

/** The column and row of the theme in use; the first dark theme when it is not on offer. */
export const themePosition = (
  columns: readonly [ThemeChoice[], ThemeChoice[]],
  id: string,
): { readonly column: 0 | 1; readonly row: number } => {
  for (const column of [0, 1] as const) {
    const row = columns[column].findIndex((theme) => theme.id === id);
    if (row >= 0) return { column, row };
  }
  return { column: columns[0].length > 0 ? 0 : 1, row: -1 };
};
