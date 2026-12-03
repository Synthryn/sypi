/** Package settings (Settings > Plugins tab > Package settings > Security scan settings); every field is optional. */
export type Severity = "critical" | "high" | "medium" | "low";
export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low"];

export interface Configuration {
  /**
   * Paths left out of every scan. A pattern with no `/` matches a file or folder name anywhere
   * (`node_modules`, `*.min.js`); one with `/` matches from the scan root (`docs/**`, `src/gen/*.ts`).
   */
  readonly ignore: readonly string[];
  /** Findings below this severity are not reported. */
  readonly minSeverity: Severity;
  readonly maxFindings: number;
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  /** Characters of the offending line kept as the snippet. */
  readonly snippetChars: number;
  /** Whether random-looking quoted strings are reported as possible secrets. */
  readonly entropyScan: boolean;
  /** Shannon bits per character a quoted string needs to count as random-looking. */
  readonly entropyThreshold: number;
  /** Recheck the newest stored scan against the files before each new scan is saved. */
  readonly validateOnScan: boolean;
}

const DEFAULT_IGNORE: readonly string[] = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".cache",
  ".sypi",
  "*.min.js",
  "*.map",
];

export const DEFAULTS: Configuration = {
  ignore: DEFAULT_IGNORE,
  minSeverity: "low",
  maxFindings: 50,
  maxFiles: 5000,
  maxFileBytes: 512 * 1024,
  snippetChars: 160,
  entropyScan: true,
  entropyThreshold: 4.5,
  validateOnScan: false,
};

/** Whole-number settings; entropyThreshold is fractional and checked on its own below. */
type NumberKey = Exclude<
  {
    [K in keyof Configuration]: Configuration[K] extends number ? K : never;
  }[keyof Configuration],
  "entropyThreshold"
>;
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxFindings: [1, 100],
  maxFiles: [1, 50000],
  maxFileBytes: [1024, 8 * 1024 * 1024],
  snippetChars: [40, 400],
};

const fail = (why: string) => new Error(`Invalid security-scan configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    "ignore",
    "minSeverity",
    "entropyScan",
    "entropyThreshold",
    "validateOnScan",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const result = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    result[key] = given;
  }
  const ignore = input["ignore"] ?? DEFAULTS.ignore;
  if (
    !Array.isArray(ignore) ||
    ignore.length > 200 ||
    ignore.some((item) => typeof item !== "string" || item === "" || item.length > 256)
  )
    throw fail("ignore must be a list of up to 200 non-empty patterns");
  const wanted = input["minSeverity"] ?? DEFAULTS.minSeverity;
  const minSeverity = SEVERITIES.find((name) => name === wanted);
  if (minSeverity === undefined) throw fail(`minSeverity must be one of ${SEVERITIES.join(", ")}`);
  const entropyScan = input["entropyScan"] ?? DEFAULTS.entropyScan;
  if (typeof entropyScan !== "boolean") throw fail("entropyScan must be true or false");
  const threshold = input["entropyThreshold"] ?? DEFAULTS.entropyThreshold;
  if (typeof threshold !== "number" || !(threshold >= 3 && threshold <= 6))
    throw fail("entropyThreshold must be a number from 3 to 6");
  const validateOnScan = input["validateOnScan"] ?? DEFAULTS.validateOnScan;
  if (typeof validateOnScan !== "boolean") throw fail("validateOnScan must be true or false");
  return {
    ...result,
    ignore,
    minSeverity,
    entropyScan,
    entropyThreshold: threshold,
    validateOnScan,
  };
}

/** Compiles ignore patterns once; the matcher takes a root-relative path with `/` separators. */
export function ignorer(patterns: readonly string[]): (path: string) => boolean {
  const matchers = patterns.map((pattern) => {
    const anchored = pattern.includes("/");
    const source = pattern
      .replace(/^\.?\//u, "")
      .replace(/\/+$/u, "")
      .split(/(\*\*\/?|\*|\?)/u)
      .map((part) =>
        part === "**/" || part === "**"
          ? ".*"
          : part === "*"
            ? "[^/]*"
            : part === "?"
              ? "[^/]"
              : part.replace(/[.+^${}()|[\]\\]/gu, "\\$&"),
      )
      .join("");
    return { anchored, regex: new RegExp(`^${source}$`, "u") };
  });
  return (path) => {
    const parts = path.split("/");
    return matchers.some(({ anchored, regex }) =>
      anchored
        ? parts.some((_, at) => regex.test(parts.slice(0, at + 1).join("/")))
        : parts.some((part) => regex.test(part)),
    );
  };
}
