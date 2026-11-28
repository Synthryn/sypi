/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export const FOCUS = ["bugs", "security", "performance", "tests", "style"] as const;
export type Focus = (typeof FOCUS)[number];
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Configuration {
  /** What the reviewer looks for. */
  readonly focus: readonly Focus[];
  /** Most findings kept (the most severe first). */
  readonly maxFindings: number;
  /** Findings below this severity are dropped. */
  readonly minSeverity: Severity;
  /** The child role (bound to the profile model) that reviews. */
  readonly role: string;
  /** Largest diff text, in bytes, one reviewer request carries. */
  readonly maxDiffBytes: number;
  /** Reviewer requests per run; a bigger diff is split across them, the rest is reported unreviewed. */
  readonly maxRequests: number;
  /** Lines shown each side of a finding when it is opened. */
  readonly contextLines: number;
  /** Whether new files git does not track yet are reviewed too. */
  readonly includeUntracked: boolean;
  /** Whether the reviewer may propose a patch for a finding. */
  readonly suggestions: boolean;
  /** Whether Open also shows the file in the client's editor pane. */
  readonly openInEditor: boolean;
}

export const DEFAULTS: Configuration = {
  focus: ["bugs", "security", "performance", "tests"],
  maxFindings: 12,
  minSeverity: "low",
  role: "reviewer",
  maxDiffBytes: 30_000,
  maxRequests: 2,
  contextLines: 6,
  includeUntracked: true,
  suggestions: true,
  openInEditor: true,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxFindings: [1, 50],
  maxDiffBytes: [4000, 36_000],
  maxRequests: [1, 4],
  contextLines: [1, 30],
};

const fail = (why: string) => new Error(`Invalid review configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    "focus",
    "minSeverity",
    "role",
    "includeUntracked",
    "suggestions",
    "openInEditor",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const numbers: Record<string, number> = {};
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key] ?? (DEFAULTS as unknown as Record<string, number>)[key];
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    numbers[key] = given;
  }
  const focus = input["focus"] ?? DEFAULTS.focus;
  if (
    !Array.isArray(focus) ||
    focus.length === 0 ||
    new Set(focus).size !== focus.length ||
    focus.some((item) => !FOCUS.includes(item as Focus))
  )
    throw fail(`focus must be a non-empty list of distinct names from ${FOCUS.join(", ")}`);
  const minSeverity = input["minSeverity"] ?? DEFAULTS.minSeverity;
  if (!SEVERITIES.includes(minSeverity as Severity))
    throw fail(`minSeverity must be one of ${SEVERITIES.join(", ")}`);
  const role = input["role"] ?? DEFAULTS.role;
  if (typeof role !== "string" || !/^[\w.-]{1,64}$/u.test(role))
    throw fail("role must be a child role id");
  const flags: Record<string, boolean> = {};
  for (const key of ["includeUntracked", "suggestions", "openInEditor"] as const) {
    const given = input[key] ?? DEFAULTS[key];
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    flags[key] = given;
  }
  return {
    ...(numbers as unknown as Configuration),
    ...(flags as unknown as Configuration),
    focus: focus as Focus[],
    minSeverity: minSeverity as Severity,
    role,
  };
}
