/** How much chrome a transcript entry or list row spends. */
export type Density = "carded" | "compact" | "dense";

export const DEFAULT_DENSITY: Density = "carded";

/** Below this width a frame leaves too little inner room, so carded collapses. */
export const FRAME_MIN_COLUMNS = 32;

const DENSITY_ENV = "SYPI_DENSITY";

/** Coerce an untrusted density string, or undefined when it names no level. */
export function parseDensity(raw: unknown): Density | undefined {
  return raw === "carded" || raw === "compact" || raw === "dense" ? raw : undefined;
}

/** Resolve the environment override, then the profile value, then the default. */
export function densityLevel(
  configured: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Density {
  return parseDensity(env[DENSITY_ENV]) ?? parseDensity(configured) ?? DEFAULT_DENSITY;
}

/** Collapse carded density when the frame would consume the useful width. */
export function effectiveDensity(density: Density, width: number): Density {
  if (density !== "carded") return density;
  return width >= FRAME_MIN_COLUMNS ? "carded" : "compact";
}

export interface DensityMetrics {
  readonly framed: boolean;
  readonly chromeRows: number;
  readonly gapRows: number;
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

/** Calculate the complete row cost for equally sized transcript entries. */
export function entryRows(density: Density, bodyRows: number, count: number): number {
  if (count <= 0) return 0;
  const metrics = METRICS[density];
  const perEntry = Math.max(0, bodyRows) + 1 + metrics.chromeRows;
  return perEntry * count + metrics.gapRows * (count - 1);
}
