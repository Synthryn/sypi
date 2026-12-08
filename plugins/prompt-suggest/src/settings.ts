export interface Settings {
  readonly enabled: boolean;
  readonly maxChars: number;
  readonly wordCompletion: boolean;
  /** Shortest typed prefix that is completed. */
  readonly wordPrefix: number;
  /** Most words kept in the index. */
  readonly wordHistory: number;
}

const bounded = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;

export function settingsOf(value: unknown): Settings {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    enabled: c["enabled"] === true,
    maxChars: bounded(c["maxChars"], 20, 400, 120),
    wordCompletion: c["wordCompletion"] === true,
    wordPrefix: bounded(c["wordPrefix"], 2, 8, 3),
    wordHistory: bounded(c["wordHistory"], 200, 5000, 2000),
  };
}
