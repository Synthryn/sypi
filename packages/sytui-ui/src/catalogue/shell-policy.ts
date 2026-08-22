import { responsiveVariant } from "@sytui/primitives";
import type { UIKey, UISemantics } from "@sytui/jsx";

/** Shared breakpoint and bounds used by catalogue and responsive shell surfaces. */
export const NARROW_COLUMNS = 40;
export const DEFAULT_COLUMNS = 80;
export const MAX_COLUMNS = 32_768;

export type ResponsiveMode = "wide" | "narrow";

/**
 * Chooses the shared wide/narrow policy used by responsive terminal surfaces.
 * Invalid widths fail closed to the narrow layout so navigation never consumes
 * the whole screen by accident.
 */
export function responsiveMode(columns: number): ResponsiveMode {
  const safeColumns = Number.isSafeInteger(columns) ? columns : 0;
  return responsiveVariant("sidebar", safeColumns) === "sidebar" ? "wide" : "narrow";
}

export function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.min(MAX_COLUMNS, Math.max(1, value));
}

export function boundedSidebarWidth(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_COLUMNS, Math.max(1, value)) : 1;
}

export function narrowDrawerWidth(columns: number, sidebarWidth: number): number {
  const preferred = Math.max(1, Math.floor(columns * 0.75));
  return Math.max(1, Math.min(sidebarWidth, preferred));
}

export function suffixedId(id: UIKey | undefined, suffix: string): UIKey | undefined {
  return id === undefined ? undefined : `${String(id)}:${suffix}`;
}

export function shellSemantics(source: UISemantics | undefined, label: string): UISemantics {
  return Object.freeze({ ...source, role: "application", name: source?.name ?? label });
}
