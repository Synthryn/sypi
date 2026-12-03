export interface Settings {
  readonly enabled: boolean;
  /** Longest a single hold lasts, in hours, in case a run's end is never seen. */
  readonly maxHours: number;
}

export function settingsOf(value: unknown): Settings {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const hours = c["maxHours"];
  return {
    enabled: c["enabled"] === true,
    maxHours:
      typeof hours === "number" && Number.isSafeInteger(hours) && hours >= 1 && hours <= 48
        ? hours
        : 12,
  };
}
