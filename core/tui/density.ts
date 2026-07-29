/**
 * sypi-core/tui/density — how many rows a turn is allowed to spend.
 *
 * Carded ships as the default because the interface is the product, and the
 * cost of that was accepted rather than discovered: a framed entry spends three
 * more rows than a dense one, so scrollback fills roughly three times faster.
 * The release valve is that density is a profile field, not a constraint.
 *
 * The narrow case is the hard one. A frame costs two columns of chrome on each
 * side, so below {@link FRAME_MIN_COLUMNS} carded renders as compact — a real
 * collapse to a cheaper layout, never a truncated frame.
 */

/** How much chrome a transcript entry or list row spends. */
export type Density = "carded" | "compact" | "dense";

export const DEFAULT_DENSITY: Density = "carded";

/** Below this width a frame leaves too little inner room, so carded collapses. */
export const FRAME_MIN_COLUMNS = 32;

/** Environment override, checked before the profile (mirrors `motion.ts`). */
const DENSITY_ENV = "SYPI_DENSITY";

/** Coerce an untrusted density string, or undefined when it names no level. */
export function parseDensity(raw: unknown): Density | undefined {
  return raw === "carded" || raw === "compact" || raw === "dense" ? raw : undefined;
}

/** The density in force: `SYPI_DENSITY`, then the profile's value, then the default. */
export function densityLevel(
  configured: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Density {
  return parseDensity(env[DENSITY_ENV]) ?? parseDensity(configured) ?? DEFAULT_DENSITY;
}

/**
 * The density actually rendered at `width`. Carded needs room for a frame; a
 * terminal too narrow for one gets compact instead of a frame that would eat
 * the content it is supposed to hold.
 */
export function effectiveDensity(density: Density, width: number): Density {
  if (density !== "carded") return density;
  return width >= FRAME_MIN_COLUMNS ? "carded" : "compact";
}

/** The row and column costs one entry pays at a density. */
export interface DensityMetrics {
  /** Draw each entry inside a card frame. */
  readonly framed: boolean;
  /** Rows of chrome per entry (frame rules). */
  readonly chromeRows: number;
  /** Blank rows between neighbouring entries. */
  readonly gapRows: number;
  /** Columns the entry's content is inset by (gutter or frame border). */
  readonly inset: number;
}

const METRICS: Readonly<Record<Density, DensityMetrics>> = {
  carded: { framed: true, chromeRows: 2, gapRows: 1, inset: 2 },
  compact: { framed: false, chromeRows: 0, gapRows: 1, inset: 2 },
  dense: { framed: false, chromeRows: 0, gapRows: 0, inset: 0 },
};

export function densityMetrics(density: Density): DensityMetrics {
  return METRICS[density];
}

/**
 * Rows `count` entries of `bodyRows` each cost at `density`, chrome and gaps
 * included. The scrollback budget is arithmetic on this rather than a guess.
 */
export function entryRows(density: Density, bodyRows: number, count: number): number {
  if (count <= 0) return 0;
  const metrics = METRICS[density];
  const per = Math.max(0, bodyRows) + 1 + metrics.chromeRows;
  return per * count + metrics.gapRows * (count - 1);
}
