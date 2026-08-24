import type { UIKey, UISemantics } from "@sytui/jsx";
import { boundedComponentId } from "../component-utils.ts";

/** Shared UI-owned breakpoint and bounds for catalogue and responsive shells. */
export const NARROW_COLUMNS = 40;
export const DEFAULT_COLUMNS = 80;
export const MAX_COLUMNS = 32_768;
export const DEFAULT_ROWS = 24;
export const MAX_ROWS = 32_768;
export const COMPACT_ROW_LIMIT = 6;

export type ResponsiveMode = "wide" | "narrow";
export type ResponsiveColumns = number | "auto" | undefined;
export type ResponsiveRows = number | "auto" | undefined;

export interface ShellViewport {
  readonly columns: number;
  readonly rows: number;
}

/** The vertical slots that can be kept visible when a narrow terminal is short. */
export interface ShellRowBudget {
  readonly viewport: number;
  readonly commandBar: number;
  readonly navbar: number;
  readonly body: number;
  readonly legend: number;
  readonly status: number;
}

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

export function boundedRows(value: ResponsiveRows): number {
  if (value === undefined || value === "auto") return DEFAULT_ROWS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.min(MAX_ROWS, Math.max(1, value));
}

/** Bound both terminal dimensions before layout or responsive policy decisions. */
export function boundedShellViewport(
  columns: ResponsiveColumns,
  rows: ResponsiveRows,
): ShellViewport {
  return Object.freeze({ columns: boundedColumns(columns), rows: boundedRows(rows) });
}

/**
 * Return the latest bounded dimensions while reusing an unchanged viewport.
 * Hosts can call this from a resize stream without retaining an unbounded queue.
 */
export function coalesceShellViewport(
  previous: ShellViewport | undefined,
  next: ShellViewport,
): ShellViewport {
  const bounded = boundedShellViewport(next.columns, next.rows);
  if (
    previous !== undefined &&
    previous.columns === bounded.columns &&
    previous.rows === bounded.rows
  ) {
    return previous;
  }
  return bounded;
}

/** Prioritize the command bar and body when vertical chrome cannot fit. */
export function resolveShellRowBudget(
  viewportRows: number,
  options: Readonly<{
    readonly commandBar?: boolean;
    readonly navbar?: boolean;
    readonly legend?: boolean;
    readonly status?: boolean;
  }> = {},
): ShellRowBudget {
  const viewport = boundedRows(viewportRows);
  let remaining = viewport;
  const commandBar = options.commandBar === true ? Math.min(1, remaining) : 0;
  remaining -= commandBar;
  const body = Math.min(1, remaining);
  remaining -= body;
  const navbar = options.navbar === true ? Math.min(1, remaining) : 0;
  remaining -= navbar;
  const legend = options.legend === true ? Math.min(1, remaining) : 0;
  remaining -= legend;
  const status = options.status === true ? Math.min(1, remaining) : 0;
  return { viewport, commandBar, navbar, body: body + remaining, legend, status };
}

export function compactShell(columns: number, rows: number): boolean {
  return responsiveMode(columns) === "narrow" && boundedRows(rows) <= COMPACT_ROW_LIMIT;
}

export function boundedSidebarWidth(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_COLUMNS, Math.max(1, value)) : 1;
}

export function narrowDrawerWidth(columns: number, sidebarWidth: number): number {
  const preferred = Math.max(1, Math.floor(columns * 0.75));
  return Math.max(1, Math.min(sidebarWidth, preferred));
}

export function suffixedId(id: UIKey | undefined, suffix: string): UIKey | undefined {
  return id === undefined ? undefined : boundedComponentId(`${String(id)}:${suffix}`);
}

export function shellSemantics(source: UISemantics | undefined, label: string): UISemantics {
  return Object.freeze({ ...source, role: "application", name: source?.name ?? label });
}
