/** Package settings (Settings > Plugins tab > Package settings > Secrets settings); every field is optional. */
export interface Configuration {
  /** Whether secrets are kept out of requests at all. Off unless turned on. */
  readonly enabled: boolean;
  /** Whether well-known token shapes (provider keys, tokens, private keys, JWTs, auth headers) are found by pattern. */
  readonly detectKnown: boolean;
  /** Exact values to hide wherever they appear. */
  readonly values: readonly string[];
  /**
   * Named secret values: each command the agent runs gets them as environment variables, and their
   * values are hidden wherever they appear. The names are the variable names.
   */
  readonly environment: Readonly<Record<string, string>>;
}

export const DEFAULTS: Configuration = {
  enabled: false,
  detectKnown: true,
  values: [],
  environment: {},
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const validValue = (item: unknown): item is string =>
  typeof item === "string" && item.length >= 6 && item.length <= 512 && !item.includes("\0");

const fail = (why: string) => new Error(`Invalid secrets configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const fields = value as Record<string, unknown>;
  for (const key of Object.keys(fields))
    if (!["enabled", "detectKnown", "values", "environment"].includes(key))
      throw fail(`unknown ${key}`);
  const { enabled, detectKnown, values, environment } = fields;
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
  if (
    environment !== undefined &&
    (typeof environment !== "object" ||
      environment === null ||
      Array.isArray(environment) ||
      Object.keys(environment).length > 64 ||
      !Object.entries(environment).every(([name, item]) => NAME.test(name) && validValue(item)))
  )
    throw fail("environment must map at most 64 variable names to texts of 6-512 characters");
  return {
    enabled: (enabled as boolean | undefined) ?? DEFAULTS.enabled,
    detectKnown: (detectKnown as boolean | undefined) ?? DEFAULTS.detectKnown,
    values: [...new Set((values as string[] | undefined) ?? [])],
    environment: { ...(environment as Record<string, string> | undefined) },
  };
}
