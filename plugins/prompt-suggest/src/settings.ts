export interface Settings {
  readonly enabled: boolean;
  readonly maxChars: number;
}

export function settingsOf(value: unknown): Settings {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const max = c["maxChars"];
  return {
    enabled: c["enabled"] === true,
    maxChars:
      typeof max === "number" && Number.isSafeInteger(max) && max >= 20 && max <= 400 ? max : 120,
  };
}
