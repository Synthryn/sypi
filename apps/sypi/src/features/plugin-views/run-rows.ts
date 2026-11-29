/**
 * How a run of buttons lays out in `available` columns: `widths` are the buttons' own widths, `gap`
 * the columns between two. A run that fits stays one row (`[n]`); one that does not is split into
 * the fewest rows with an even count each (4 buttons: 2 + 2, never 3 + 1), so no row ends with a
 * lone button beside a full one. A split row draws equal-width cells, so it fits when its widest
 * button times its count does, not when the sum does. Returns the number of buttons in each row.
 */
export function runRows(widths: readonly number[], available: number, gap: number): number[] {
  const n = widths.length;
  const fits = (from: number, to: number, equal: boolean): boolean => {
    const row = widths.slice(from, to);
    const used = equal ? Math.max(0, ...row) * row.length : row.reduce((sum, w) => sum + w, 0);
    return used + gap * Math.max(0, to - from - 1) <= available;
  };
  for (let rows = 1; rows <= n; rows += 1) {
    const base = Math.floor(n / rows);
    const extra = n % rows;
    const sizes = Array.from({ length: rows }, (_, row) => base + (row < extra ? 1 : 0));
    let from = 0;
    if (
      sizes.every((size) => {
        const ok = fits(from, from + size, rows > 1);
        from += size;
        return ok;
      })
    )
      return sizes;
  }
  return widths.map(() => 1);
}
