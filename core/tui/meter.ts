/**
 * jardopi-core/tui/meter — the ▓░ proportional fill meter (primitives tier,
 * T-345).
 *
 * One `cells`-wide bar whose filled portion is a ratio of the whole: the
 * statusline usage/context bars and the context-usage map cells share it instead
 * of each re-deriving `round(ratio * cells)` + glyph runs. The fill/empty glyphs
 * default to the block-shade pair (▓░) but are overridable, so a caller can draw
 * a full-block meter (█░) without a second primitive.
 */
export interface FillMeterOptions {
  /** Filled-cell glyph (default `▓`). */
  readonly filled?: string;
  /** Empty-cell glyph (default `░`). */
  readonly empty?: string;
}

/**
 * A `cells`-wide proportional meter for `ratio` in `[0, 1]`. The filled count is
 * `round(ratio * cells)` clamped to `[0, cells]`, so a full ratio fills every
 * cell and an empty one fills none; a fractional or out-of-range ratio floors to
 * a valid bar.
 */
export function fillMeter(ratio: number, cells: number, options: FillMeterOptions = {}): string {
  const total = Math.max(0, Math.floor(cells));
  const r = Number.isFinite(ratio) ? ratio : 0;
  const filled = Math.max(0, Math.min(total, Math.round(r * total)));
  const fill = options.filled ?? "▓";
  const empty = options.empty ?? "░";
  return fill.repeat(filled) + empty.repeat(total - filled);
}
