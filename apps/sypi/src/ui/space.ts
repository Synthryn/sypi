/**
 * The spacing scale, in cells: 0 to 4 columns, 0 to 2 rows. One column is two Tailwind steps and one
 * row is `16px`, so a view asks for cells and never counts steps itself.
 */
export type Cols = 0 | 1 | 2 | 3 | 4;
export type Rows = 0 | 1 | 2;

export const px = (cols: Cols): string => `px-${cols * 2}`;
export const gapX = (cols: Cols): string => `gap-x-${cols * 2}`;
export const gap = (cols: Cols): string => `gap-${cols * 2}`;
export const py = (rows: Rows): string => (rows === 0 ? "py-0" : `py-[${rows * 16}px]`);
export const gapY = (rows: Rows): string => (rows === 0 ? "gap-y-0" : `gap-y-[${rows * 16}px]`);
