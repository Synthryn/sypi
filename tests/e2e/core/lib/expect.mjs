// Assertions on semantics (visible text, highlight, focus, layout relations), never pixels or fixed columns.
import { E2EError } from "./session.mjs";

export function expect(condition, message) {
  if (!condition) throw new E2EError(message);
}

/** Non-blank characters on screen: a repaint that lost its text ("blank boxes") shows near zero. */
export const inkOf = (screen) => screen.text.join("").replace(/\s/gu, "").length;

/** The most common background of row `y` between `left` and `right` (default: the whole row). */
export function rowBackground(screen, y, left = 0, right = screen.cols) {
  const counts = new Map();
  for (const [x, length, , bg] of screen.cells[y]) {
    const span = Math.max(0, Math.min(x + length, right) - Math.max(x, left));
    if (span > 0) counts.set(bg, (counts.get(bg) ?? 0) + span);
  }
  return [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? "default";
}

/**
 * Rows of a list region whose background differs from the region's usual one: the highlighted
 * (selected / hovered) rows. `region`: `{top, bottom, left, right}` in cells; blank rows are skipped.
 */
export function highlightedRows(screen, region = {}) {
  const { top = 0, bottom = screen.rows, left = 0, right = screen.cols } = region;
  const rows = [];
  for (let y = top; y < Math.min(bottom, screen.rows); y += 1)
    if (screen.text[y].slice(left, right).trim() !== "")
      rows.push([y, rowBackground(screen, y, left, right)]);
  const counts = new Map();
  for (const [, bg] of rows) counts.set(bg, (counts.get(bg) ?? 0) + 1);
  const usual = [...counts].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  return rows.filter(([, bg]) => bg !== usual).map(([y]) => y);
}

/** Fails unless the match sits wholly inside the screen (not clipped at an edge). */
export function expectInside(hit, size, what = "element") {
  expect(
    hit.col >= 0 && hit.col + hit.width <= size.cols,
    `${what} is clipped horizontally (cols ${hit.col}..${hit.col + hit.width} of ${size.cols})`,
  );
  expect(
    hit.row >= 0 && hit.row < size.rows,
    `${what} is outside the screen (row ${hit.row} of ${size.rows})`,
  );
}

/** Fails if two matches overlap on the same row. */
export function expectNoOverlap(a, b, what = "elements") {
  const apart = a.row !== b.row || a.col + a.width <= b.col || b.col + b.width <= a.col;
  expect(apart, `${what} overlap`);
}
