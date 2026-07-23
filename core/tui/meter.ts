export interface FillMeterOptions {
  readonly filled?: string;
  readonly empty?: string;
}

export function fillMeter(ratio: number, cells: number, options: FillMeterOptions = {}): string {
  const total = Math.max(0, Math.floor(cells));
  const r = Number.isFinite(ratio) ? ratio : 0;
  const filled = Math.max(0, Math.min(total, Math.round(r * total)));
  const fill = options.filled ?? "▓";
  const empty = options.empty ?? "░";
  return fill.repeat(filled) + empty.repeat(total - filled);
}
