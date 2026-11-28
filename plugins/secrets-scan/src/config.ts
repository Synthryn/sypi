export const SEVERITIES = ["low", "medium", "high"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SOURCES = ["tree", "history"] as const;
export type Source = (typeof SOURCES)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Names (or `*` patterns) of folders never entered. */
  readonly ignore: readonly string[];
  /** File names or paths (`*` patterns) never read: lock files, bundles, minified code. */
  readonly ignoreFiles: readonly string[];
  /** Rule ids that never report (see the README for the list). */
  readonly disabledRules: readonly string[];
  /** Words in a key name (split at `_`, `-`, `.`) that make its random-looking value a finding. */
  readonly secretWords: readonly string[];
  /** Findings below this severity are left out of every list. */
  readonly minSeverity: Severity;
  readonly entropyChecks: boolean;
  /** A secret-named key's value must be this long to count. */
  readonly minSecretLength: number;
  /** ...and have at least this many bits of entropy per character, in tenths (35 is 3.5). */
  readonly minEntropyTenths: number;
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  /** Lines longer than this are skipped (minified code). */
  readonly maxLineLength: number;
  /** What the panel and the tool scan by default: the working tree, or the tree and recent commits. */
  readonly source: Source;
  /** Commits of git history looked at when history is included. */
  readonly historyCommits: number;
  readonly historyMaxMiB: number;
  /** Seconds a finished scan is reused; Rescan and a changed setting scan again at once. */
  readonly scanSeconds: number;
  /** A masked value shows how many characters it had. */
  readonly showLength: boolean;
  /** Reason written to the allowlist when the person gives none. */
  readonly defaultReason: string;
  /** Before a turn ends, warn the model about secrets in files it just changed. */
  readonly guardOnSettle: boolean;
  /** Findings the warning lists at most. */
  readonly guardMaxFindings: number;
  readonly rowsShown: number;
  readonly pathWidth: number;
  readonly allowLabel: string;
  readonly openLabel: string;
  readonly rescanLabel: string;
  /** Rows the tool returns at most. */
  readonly toolRows: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  ignore: [
    "node_modules",
    ".git",
    "dist",
    "build",
    "vendor",
    "coverage",
    "target",
    ".next",
    ".nuxt",
    ".turbo",
    ".venv",
    "venv",
    "__pycache__",
    ".cache",
  ],
  ignoreFiles: [
    "*.lock",
    "package-lock.json",
    "pnpm-lock.yaml",
    "npm-shrinkwrap.json",
    "go.sum",
    "*.min.js",
    "*.min.css",
    "*.map",
    "*.svg",
    ".sypi/secrets-allow.json",
  ],
  disabledRules: [],
  secretWords: [
    "secret",
    "token",
    "password",
    "passwd",
    "pwd",
    "apikey",
    "key",
    "credential",
    "credentials",
    "auth",
    "salt",
  ],
  minSeverity: "low",
  entropyChecks: true,
  minSecretLength: 16,
  minEntropyTenths: 35,
  maxFiles: 5000,
  maxFileKiB: 512,
  maxLineLength: 2000,
  source: "tree",
  historyCommits: 100,
  historyMaxMiB: 16,
  scanSeconds: 10,
  showLength: true,
  defaultReason: "false positive",
  guardOnSettle: false,
  guardMaxFindings: 5,
  rowsShown: 25,
  pathWidth: 60,
  allowLabel: "Mark as false positive",
  openLabel: "Open in editor",
  rescanLabel: "Rescan",
  toolRows: 50,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  minSecretLength: [8, 200],
  minEntropyTenths: [0, 60],
  maxFiles: [1, 50000],
  maxFileKiB: [1, 4096],
  maxLineLength: [100, 100000],
  historyCommits: [1, 2000],
  historyMaxMiB: [1, 256],
  scanSeconds: [0, 600],
  guardMaxFindings: [1, 20],
  rowsShown: [3, 200],
  pathWidth: [16, 200],
  toolRows: [5, 100],
};
const FLAGS = ["enabled", "entropyChecks", "showLength", "guardOnSettle"] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = {
  minSeverity: SEVERITIES,
  source: SOURCES,
};
/** Setting to its longest text. */
const TEXTS: Readonly<Record<string, number>> = {
  defaultReason: 120,
  allowLabel: 48,
  openLabel: 32,
  rescanLabel: 32,
};
const LISTS = ["ignore", "ignoreFiles", "disabledRules", "secretWords"] as const;

const fail = (why: string) => new Error(`Invalid secrets-scan configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...Object.keys(CHOICES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    ...LISTS,
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, options] of Object.entries(CHOICES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !options.includes(given))
      throw fail(`${key} must be one of ${options.join(", ")}`);
    out[key] = given;
  }
  for (const [key, max] of Object.entries(TEXTS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given === "" || given.length > max)
      throw fail(`${key} must be text of 1 to ${max} characters`);
    out[key] = given;
  }
  for (const key of LISTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      !Array.isArray(given) ||
      given.length > 64 ||
      given.some((item) => typeof item !== "string" || item === "" || item.length > 100)
    )
      throw fail(`${key} must be a list of up to 64 short strings`);
    out[key] = given;
  }
  return out as unknown as Configuration;
}
