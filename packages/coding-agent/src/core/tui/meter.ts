export interface FillMeterOptions {
  readonly filled?: string;
  readonly empty?: string;
}

/** Render a bounded fixed-cell fill meter. */
export function fillMeter(ratio: number, cells: number, options: FillMeterOptions = {}): string {
  const total = Math.max(0, Math.floor(cells));
  const normalized = Number.isFinite(ratio) ? ratio : 0;
  const count = Math.max(0, Math.min(total, Math.round(normalized * total)));
  const filled = options.filled ?? "▓";
  const empty = options.empty ?? "░";
  return filled.repeat(count) + empty.repeat(total - count);
}
