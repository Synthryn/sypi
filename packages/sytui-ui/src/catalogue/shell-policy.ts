import type { UIKey, UISemantics } from "@sytui/jsx";

/** Shared UI-owned breakpoint and bounds for catalogue and responsive shells. */
export const NARROW_COLUMNS = 40;
export const DEFAULT_COLUMNS = 80;
export const MAX_COLUMNS = 32_768;

export type ResponsiveMode = "wide" | "narrow";
export type ResponsiveColumns = number | "auto" | undefined;

/**
 * Chooses the shared wide/narrow policy used by responsive terminal surfaces.
 * Invalid widths fail closed to the narrow layout so navigation never consumes
 * the whole screen by accident.
 */
export function responsiveMode(columns: number): ResponsiveMode {
  const safeColumns = Number.isSafeInteger(columns) ? columns : 0;
  return safeColumns >= NARROW_COLUMNS ? "wide" : "narrow";
}

export function boundedColumns(value: ResponsiveColumns): number {
  if (value === undefined || value === "auto") return DEFAULT_COLUMNS;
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
