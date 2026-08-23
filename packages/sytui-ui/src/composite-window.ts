/**
 * Composite rows are lowered into the shared scene node budget. Keep the
 * caller's window request bounded before a row renderer can exhaust it.
 */
export const MAX_COMPOSITE_VISIBLE_ITEMS = 512;
export const DEFAULT_COMPOSITE_VISIBLE_ITEMS = 16;
const MAX_SCENE_NODES = 4_096;

export interface CompositeWindowRange {
  readonly start: number;
  readonly end: number;
}

export function boundedCompositeCount(value: number | undefined): number {
  if (value === undefined) return DEFAULT_COMPOSITE_VISIBLE_ITEMS;
  return Number.isSafeInteger(value)
    ? Math.min(MAX_COMPOSITE_VISIBLE_ITEMS, Math.max(1, value))
    : DEFAULT_COMPOSITE_VISIBLE_ITEMS;
}

export function boundedTableCount(value: number | undefined, columnCount: number): number {
  const requested = boundedCompositeCount(value);
  const fields = Number.isSafeInteger(columnCount) ? Math.max(0, columnCount) : 0;
  const rowBudget = Math.max(1, MAX_SCENE_NODES - fields - 4);
  const rowNodes = fields + 3;
  return Math.min(requested, Math.max(1, Math.floor(rowBudget / rowNodes)));
}

export function compositeWindowRange(
  total: number,
  activeIndex: number,
  maximum: number,
): CompositeWindowRange {
  if (total <= maximum) return { start: 0, end: total };
  const focusIndex = activeIndex < 0 ? 0 : Math.min(activeIndex, total - 1);
  const start = Math.max(0, Math.min(focusIndex - Math.floor((maximum - 1) / 2), total - maximum));
  return { start, end: start + maximum };
}
