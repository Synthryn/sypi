import type { ThemeChoice } from "./page.ts";

export type SchemeFilter = "all" | "dark" | "light";

/** What the theme step's scheme choice and search field leave in view. */
export interface ThemeFilter {
  readonly scheme: SchemeFilter;
  readonly query: string;
}

export const ALL_THEMES: ThemeFilter = { scheme: "all", query: "" };

type Columns = readonly [readonly ThemeChoice[], readonly ThemeChoice[]];

/** The themes of both columns that the theme step shows under `filter`. */
export const shownThemes = (
  [dark, light]: Columns,
  { scheme, query }: ThemeFilter,
): readonly [ThemeChoice[], ThemeChoice[]] => {
  const needle = query.trim().toLowerCase();
  const matches = (theme: ThemeChoice): boolean =>
    `${theme.name} ${theme.id}`.toLowerCase().includes(needle);
  return [
    scheme === "light" ? [] : dark.filter(matches),
    scheme === "dark" ? [] : light.filter(matches),
  ];
};

/** The column and row of the theme in use; row -1 in the first filled column when it is not shown. */
const themePosition = (
  columns: Columns,
  id: string,
): { readonly column: 0 | 1; readonly row: number } => {
  for (const column of [0, 1] as const) {
    const row = columns[column].findIndex((theme) => theme.id === id);
    if (row >= 0) return { column, row };
  }
  return { column: columns[0].length > 0 ? 0 : 1, row: -1 };
};

/** The theme `delta` rows down the column of theme `id`; the first shown one when `id` is not shown. */
const themeAlong = (columns: Columns, id: string, delta: number): ThemeChoice | undefined => {
  const { column, row } = themePosition(columns, id);
  const list = columns[column];
  return list[row < 0 ? 0 : Math.max(0, Math.min(list.length - 1, row + delta))];
};

/** The theme beside `id` in the other column, undefined at the edge; a hidden `id` counts as no edge. */
const themeAcross = (columns: Columns, id: string, direction: 1 | -1): ThemeChoice | undefined => {
  const { column, row } = themePosition(columns, id);
  if (row < 0) return columns[column][0];
  const other = column + direction;
  if (other !== 0 && other !== 1) return undefined;
  const list = columns[other];
  return list[Math.min(list.length - 1, row)];
};

/** The theme step's arrow keys: they pick only among the themes the step shows. */
export const themeKeys = (step: {
  readonly offered: () => Columns;
  readonly filter: () => ThemeFilter;
  readonly current: () => string;
  readonly show: (id: string) => void;
}) => ({
  moveTheme(delta: number): void {
    const next = themeAlong(shownThemes(step.offered(), step.filter()), step.current(), delta);
    if (next !== undefined) step.show(next.id);
  },
  crossTheme(direction: 1 | -1): boolean {
    const next = themeAcross(shownThemes(step.offered(), step.filter()), step.current(), direction);
    if (next === undefined) return false;
    step.show(next.id);
    return true;
  },
});
