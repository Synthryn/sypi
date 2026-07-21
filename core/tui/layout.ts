/**
 * jardopi-core/tui/layout — stack/box composition (primitives tier, T-335).
 *
 * A layout node is a plain `LineBuilder` — `(width) => lines` — the same shape
 * Pi's renderer drives, so builders compose freely and mount through
 * `tuiComponent` (which adds the boundary width clamp and render memo). Scope
 * is capped by design: vertical stacks, one horizontal row of fixed/grow
 * columns, padding and alignment. No wrapping flexbox, no grow/shrink
 * negotiation — a layout that seems to need flex needs a second column stack.
 *
 * Responsive by construction: `hstack` takes a declarative `collapseBelow`
 * breakpoint — under it the columns stack vertically at full width (the tools
 * split-diff `>= 100` pattern, owned here instead of per component) — and
 * every builder has defined behavior at pathological widths: cells truncate,
 * widths floor at zero, nothing garbles or throws.
 */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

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
 * Pad `text` with trailing spaces to at least `width` visible columns
 * (ANSI/wide-glyph aware). Over-wide text is returned unchanged — this pads, it
 * never truncates. `padTo("", n)` yields exactly `n` spaces: the column-fill
 * every interior-fill site needs without hand-rolling `.repeat` + `visibleWidth`.
 */
export function padTo(text: string, width: number): string {
  const pad = Math.max(0, Math.floor(width) - visibleWidth(text));
  return pad > 0 ? text + " ".repeat(pad) : text;
}

/** Fit one line to at most `width` columns (ANSI/wide-glyph aware, ellipsis on cut). */
function fit(line: string, width: number): string {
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
      const fitted = fit(line, inner);
      const offset = alignOffset(align, inner - visibleWidth(fitted));
      return " ".repeat(left + offset) + fitted;
    });
    return [...Array<string>(top).fill(""), ...body, ...Array<string>(bottom).fill("")];
  };
}

/**
 * One horizontal row of columns. Fixed columns take their size (clipped to
 * what remains, left to right); grow columns split the leftover, the leftmost
 * taking the rounding remainder one column each. Cells truncate to their
 * column, shorter columns pad with blanks to the tallest, and below
 * `collapseBelow` the whole row degrades to a vertical stack at full width.
 */
export function hstack(columns: readonly Column[], options: HstackOptions = {}): LineBuilder {
  const gap = Math.max(0, options.gap ?? 1);
  const collapseBelow = options.collapseBelow ?? 0;
  const sep = " ".repeat(gap);
  return (width) => {
    if (width < collapseBelow) return columns.flatMap((column) => column.child(width));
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
  const fitted = fit(line, width);
  const slack = width - visibleWidth(fitted);
  const lead = alignOffset(align, slack);
  const trail = last ? 0 : slack - lead;
  return " ".repeat(lead) + fitted + " ".repeat(trail);
}
