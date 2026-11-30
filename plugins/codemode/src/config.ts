/** Package settings (Settings > Plugins); a missing or out-of-range value falls back to its default. */
export interface Settings {
  readonly timeoutSeconds: number;
  readonly maxToolCalls: number;
  readonly maxOutputBytes: number;
  readonly concurrency: number;
  readonly catalogSize: number;
}
export const RANGES = {
  timeoutSeconds: { min: 1, max: 300, default: 60 },
  maxToolCalls: { min: 1, max: 128, default: 32 },
  maxOutputBytes: { min: 500, max: 12000, default: 6000 },
  concurrency: { min: 1, max: 8, default: 4 },
  catalogSize: { min: 200, max: 1800, default: 1200 },
} as const;

export function settingsOf(value: unknown): Settings {
  const given =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const pick = (name: keyof typeof RANGES): number => {
    const { min, max, default: fallback } = RANGES[name];
    const set = given[name];
    return typeof set === "number" && Number.isSafeInteger(set) && set >= min && set <= max
      ? set
      : fallback;
  };
  return {
    timeoutSeconds: pick("timeoutSeconds"),
    maxToolCalls: pick("maxToolCalls"),
    maxOutputBytes: pick("maxOutputBytes"),
    concurrency: pick("concurrency"),
    catalogSize: pick("catalogSize"),
  };
}
