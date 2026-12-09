/** Package settings (Settings > Plugins tab > Package settings > Secrets settings); every field is optional. */
export interface Configuration {
  /** Whether secrets are kept out of requests at all. Off unless turned on. */
  readonly enabled: boolean;
  /** Whether well-known token shapes (provider keys, tokens, private keys, JWTs, auth headers) are found by pattern. */
  readonly detectKnown: boolean;
  /** Exact values to hide wherever they appear. */
  readonly values: readonly string[];
}

export const DEFAULTS: Configuration = { enabled: false, detectKnown: true, values: [] };

const fail = (why: string) => new Error(`Invalid secrets configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const fields = value as Record<string, unknown>;
  for (const key of Object.keys(fields))
    if (!["enabled", "detectKnown", "values"].includes(key)) throw fail(`unknown ${key}`);
  const { enabled, detectKnown, values } = fields;
  for (const [key, flag] of [
    ["enabled", enabled],
    ["detectKnown", detectKnown],
  ] as const)
    if (flag !== undefined && typeof flag !== "boolean") throw fail(`${key} must be true or false`);
  if (
    values !== undefined &&
    (!Array.isArray(values) ||
      values.length > 64 ||
      !values.every((item) => typeof item === "string" && item.length >= 6 && item.length <= 512))
  )
    throw fail("values must be a list of at most 64 texts of 6-512 characters");
  return {
    enabled: (enabled as boolean | undefined) ?? DEFAULTS.enabled,
    detectKnown: (detectKnown as boolean | undefined) ?? DEFAULTS.detectKnown,
    values: [...new Set((values as string[] | undefined) ?? [])],
  };
}
