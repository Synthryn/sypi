/**
 * sypi-core/tui/layout — stack/box composition. A layout node is a plain
 * `LineBuilder` — `(width) => lines`. Scope is capped by design: vstack,
 * one hstack row of fixed/grow columns, padding, alignment; no flexbox.
 */
import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";

/** The universal render shape: lines for a viewport width. */
export type LineBuilder = (width: number) => string[];

/** Horizontal alignment of content inside its box or column. */
export type Align = "left" | "center" | "right";

/** Blank columns/rows around a boxed child. */
export interface Padding {
  readonly top?: number;
  readonly bottom?: number;
  readonly left?: number;
  readonly right?: number;
}

export interface BoxOptions {
  readonly padding?: Padding;
  readonly align?: Align;
}

/** One `hstack` column: fixed column count, or "grow" to share the leftover. */
export interface Column {
  readonly child: LineBuilder;
  readonly size: number | "grow";
  readonly align?: Align;
}

export interface HstackOptions {
  /** Spaces between neighbouring columns (default 1). */
  readonly gap?: number;
  /** Below this total width the columns stack vertically at full width. */
  readonly collapseBelow?: number;
}

/**
 * Pad `text` with trailing spaces to at least `width` visible columns.
 * Over-wide text is returned unchanged — this pads, it never truncates.
 */
export function padTo(text: string, width: number): string {
  const pad = Math.max(0, Math.floor(width) - visibleWidth(text));
  return pad > 0 ? text + " ".repeat(pad) : text;
}

/** Fit one line to at most `width` columns (ANSI/wide-glyph aware, ellipsis on cut). */
export function fitLine(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

/** Leading pad that realises `align` for a line with `slack` spare columns. */
function alignOffset(align: Align, slack: number): number {
  return align === "right" ? slack : align === "center" ? Math.floor(slack / 2) : 0;
}

/** Stack children top to bottom — each child renders at the full width. */
export function vstack(children: readonly LineBuilder[]): LineBuilder {
  return (width) => children.flatMap((child) => child(width));
}

/**
 * Pad and align a child. The child renders at the inner width (never below
 * one column), over-wide lines truncate, and alignment adds only leading
 * spaces — trailing pad is invisible and deliberately omitted.
 */
export function box(child: LineBuilder, options: BoxOptions = {}): LineBuilder {
  const pad = options.padding ?? {};
  const top = Math.max(0, pad.top ?? 0);
  const bottom = Math.max(0, pad.bottom ?? 0);
  const left = Math.max(0, pad.left ?? 0);
  const right = Math.max(0, pad.right ?? 0);
  const align = options.align ?? "left";
  return (width) => {
    const inner = Math.max(1, width - left - right);
    const body = child(inner).map((line) => {
      const fitted = fitLine(line, inner);
      const offset = alignOffset(align, inner - visibleWidth(fitted));
      return " ".repeat(left + offset) + fitted;
    });
    return [...Array<string>(top).fill(""), ...body, ...Array<string>(bottom).fill("")];
  };
}

/**
 * One horizontal row of columns. Fixed columns take their size, grow columns
 * split the leftover; below `collapseBelow` it degrades to a vertical stack.
 */
export function hstack(columns: readonly Column[], options: HstackOptions = {}): LineBuilder {
  const gap = Math.max(0, options.gap ?? 1);
  const collapseBelow = options.collapseBelow ?? 0;
  const sep = " ".repeat(gap);
  return (width) => {
    // Collapsing must still fit: a stacked column has the whole width to
    // itself, but a child that over-runs it would crash the renderer.
    if (width < collapseBelow) {
      return columns.flatMap((column) => column.child(width).map((line) => fitLine(line, width)));
    }
    const widths = columnWidths(columns, gap, width);
    const rendered = columns.map((column, i) => {
      const w = widths[i] ?? 0;
      return w > 0 ? column.child(w) : [];
    });
    const height = rendered.reduce((max, lines) => Math.max(max, lines.length), 0);
    const rows: string[] = [];
    for (let r = 0; r < height; r++) {
      const cells = columns.map((column, i) =>
        cell(
          rendered[i]?.[r] ?? "",
          widths[i] ?? 0,
          column.align ?? "left",
          i === columns.length - 1,
        ),
      );
      rows.push(cells.join(sep).trimEnd());
    }
    return rows;
  };
}

/** Distribute `width` across the columns: fixed first, grow shares the rest. */
function columnWidths(columns: readonly Column[], gap: number, width: number): number[] {
  let avail = Math.max(0, width - gap * Math.max(0, columns.length - 1));
  const widths = columns.map(() => 0);
  columns.forEach((column, i) => {
    if (column.size === "grow") return;
    const take = Math.min(Math.max(0, Math.floor(column.size)), avail);
    widths[i] = take;
    avail -= take;
  });
  const grow = columns.flatMap((column, i) => (column.size === "grow" ? [i] : []));
  if (grow.length === 0) return widths;
  const base = Math.floor(avail / grow.length);
  const extra = avail % grow.length;
  grow.forEach((idx, k) => {
    widths[idx] = base + (k < extra ? 1 : 0);
  });
  return widths;
}

/** Fit + pad one cell to exactly `width` (trailing pad skipped on the last cell). */
function cell(line: string, width: number, align: Align, last: boolean): string {
  const fitted = fitLine(line, width);
  const slack = width - visibleWidth(fitted);
  const lead = alignOffset(align, slack);
  const trail = last ? 0 : slack - lead;
  return " ".repeat(lead) + fitted + " ".repeat(trail);
}
