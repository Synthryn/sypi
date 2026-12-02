export interface Limits {
  maxFiles: number;
  maxMatches: number;
  requestTimeoutSeconds: number;
  maxFileBytes: number;
  snippetLines: number;
}
export const DEFAULT_LIMITS: Limits = {
  maxFiles: 50,
  maxMatches: 500,
  requestTimeoutSeconds: 15,
  maxFileBytes: 1024 * 1024,
  snippetLines: 10,
};
const RANGES = {
  maxFiles: [1, 100],
  maxMatches: [1, 2000],
  requestTimeoutSeconds: [1, 120],
  maxFileBytes: [65536, 8388608],
  snippetLines: [0, 50],
} as const;

/** The package settings that bound the tools; an absent one keeps its default. */
export function limitsOf(value: unknown): Limits {
  const given = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(RANGES) as (keyof Limits)[]) {
    const item = given[key];
    if (item === undefined) continue;
    const [min, max] = RANGES[key];
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max)
      throw new Error(`${key} must be a whole number from ${min} to ${max}`);
    limits[key] = item;
  }
  return limits;
}
