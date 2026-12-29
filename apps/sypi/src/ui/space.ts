/**
 * The spacing scale, in cells: 0 to 4 columns, 0 to 2 rows. Each step is a theme token
 * (`space.col1`... `--spacing-col-1`...), so a view asks for cells and a theme resizes them all.
 * Literal tables, not template strings: the build collects the stylesheet's classes from literals.
 */
export type Cols = 0 | 1 | 2 | 3 | 4;
export type Rows = 0 | 1 | 2;

const PX = ["px-0", "px-col-1", "px-col-2", "px-col-3", "px-col-4"] as const;
const GAP = ["gap-0", "gap-col-1", "gap-col-2", "gap-col-3", "gap-col-4"] as const;
const PY = ["py-0", "py-row-1", "py-row-2"] as const;
const GAP_Y = ["gap-y-0", "gap-y-row-1", "gap-y-row-2"] as const;

export const px = (cols: Cols): string => PX[cols];
export const gap = (cols: Cols): string => GAP[cols];
export const py = (rows: Rows): string => PY[rows];
export const gapY = (rows: Rows): string => GAP_Y[rows];

/**
 * The air a bordered card needs inside its top and bottom edge: a row on pixels, where the line
 * takes none and the text would touch it; nothing on cells, where the line is that row.
 */
export const EDGE_PAD = "pixel:py-row-1";

/** Half a row of air on pixels only, where cells would round it up to a whole row: a framed card's header. */
export const HALF_PAD_Y = "pixel:py-[0.5rem]";

/** `HALF_PAD_Y` under a framed card's body only, so its last line stands off the border. */
export const HALF_PAD_BOTTOM = "pixel:pb-[0.5rem]";

/**
 * A list row on a sheet's content column: one cell out at each side, one cell of padding, so its
 * words start where the sheet's title and field do and its fill stands around them.
 */
export const SHEET_BLEED = "self-stretch -mx-col-1";
