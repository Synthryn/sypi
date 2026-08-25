declare const viewportExtentBrand: unique symbol;

/** A finite, floored terminal extent that is never negative. */
export type ViewportExtent = number & { readonly [viewportExtentBrand]: true };

export interface TerminalDimensionsInput {
  readonly columns?: number;
  readonly rows?: number;
}

export interface TerminalDimensionDefaults {
  readonly columns: number;
  readonly rows: number;
}

export interface TerminalDimensions {
  readonly columns: ViewportExtent;
  readonly rows: ViewportExtent;
}

export interface BodyRowBounds {
  readonly minimum: number;
  readonly maximum: number;
}

export const MIN_SAFE_COLUMNS = 20;
export const NARROW_BREAKPOINT_COLUMNS = 60;
export const COMPACT_BODY_ROW_BOUNDS: BodyRowBounds = { minimum: 3, maximum: 12 };

export type ResponsiveViewportMode =
  | {
      readonly kind: "too-small";
      readonly columns: ViewportExtent;
      readonly usable: false;
      readonly stacked: true;
    }
  | {
      readonly kind: "stacked";
      readonly columns: ViewportExtent;
      readonly usable: true;
      readonly stacked: true;
    }
  | {
      readonly kind: "split";
      readonly columns: ViewportExtent;
      readonly usable: true;
      readonly stacked: false;
    };

function positiveExtent(value: number | undefined, fallback: number): ViewportExtent {
  const candidate =
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  if (!Number.isFinite(candidate) || candidate <= 0) return 0 as ViewportExtent;
  return Math.floor(candidate) as ViewportExtent;
}

function nonNegativeExtent(value: number): ViewportExtent {
  if (!Number.isFinite(value) || value <= 0) return 0 as ViewportExtent;
  return Math.floor(value) as ViewportExtent;
}

/** Normalize caller-supplied dimensions against caller-owned explicit defaults. */
export function normalizeTerminalDimensions(
  dimensions: TerminalDimensionsInput,
  defaults: TerminalDimensionDefaults,
): TerminalDimensions {
  return {
    columns: positiveExtent(dimensions.columns, defaults.columns),
    rows: positiveExtent(dimensions.rows, defaults.rows),
  };
}

/** Resolve usable width after borders, padding, or other horizontal chrome. */
export function contentWidth(columns: number, horizontalChrome: number): ViewportExtent {
  const available = nonNegativeExtent(columns);
  const chrome = nonNegativeExtent(horizontalChrome);
  return Math.max(0, available - chrome) as ViewportExtent;
}

/** Resolve usable height after headers, borders, legends, or other vertical chrome. */
export function contentRows(rows: number, verticalChrome: number): ViewportExtent {
  const available = nonNegativeExtent(rows);
  const chrome = nonNegativeExtent(verticalChrome);
  return Math.max(0, available - chrome) as ViewportExtent;
}

/** Classify terminal width at the shared safety and stacking breakpoints. */
export function responsiveViewportMode(columns: number): ResponsiveViewportMode {
  const normalized = nonNegativeExtent(columns);
  if (normalized < MIN_SAFE_COLUMNS) {
    return { kind: "too-small", columns: normalized, usable: false, stacked: true };
  }
  if (normalized < NARROW_BREAKPOINT_COLUMNS) {
    return { kind: "stacked", columns: normalized, usable: true, stacked: true };
  }
  return { kind: "split", columns: normalized, usable: true, stacked: false };
}

/** Derive a body-row budget from viewport rows, chrome, and explicit bounds. */
export function boundedBodyRows(
  rows: number,
  verticalChrome: number,
  bounds: BodyRowBounds,
): ViewportExtent {
  const minimum = nonNegativeExtent(bounds.minimum);
  const maximum = Math.max(minimum, nonNegativeExtent(bounds.maximum));
  const available = contentRows(rows, verticalChrome);
  return Math.min(maximum, Math.max(minimum, available)) as ViewportExtent;
}
