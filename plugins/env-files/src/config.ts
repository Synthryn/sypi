export const REVEALS = ["none", "length", "edges"] as const;
export const VIEWS = ["issues", "all"] as const;
export type Reveal = (typeof REVEALS)[number];
export type View = (typeof VIEWS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Names (or `*` patterns) of folders and files never entered. */
  readonly ignore: readonly string[];
  /** A file `.env.<suffix>` is a template; the first suffix that exists pairs with `.env`. */
  readonly templateSuffixes: readonly string[];
  /** Keys never reported by any check (`*` matches anything), e.g. `NEXT_PUBLIC_*`. */
  readonly ignoreKeys: readonly string[];
  /** Words in a key name (split at `_`, `-`, `.`) that mark its value as meant to be secret. */
  readonly secretWords: readonly string[];
  readonly maxDepth: number;
  readonly maxEntries: number;
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  /** Seconds a finished scan is reused; Rescan and a changed setting scan again at once. */
  readonly scanSeconds: number;
  readonly checkMissing: boolean;
  readonly checkExtra: boolean;
  readonly checkEmpty: boolean;
  readonly checkDuplicates: boolean;
  readonly checkMalformed: boolean;
  /** Values that look like secrets in files git tracks. */
  readonly checkSecrets: boolean;
  /** A tracked env file that is not a template and holds values. */
  readonly checkTracked: boolean;
  /** Also look for secrets in files git does not track (every env file is then a finding source). */
  readonly secretsInUntracked: boolean;
  /** A secret-named key's value must be this long to count. */
  readonly minSecretLength: number;
  /** ...and have at least this many bits of entropy per character, in tenths (30 is 3.0). */
  readonly minEntropyTenths: number;
  /** What a masked value shows: nothing, its length, or its length and first and last character. */
  readonly reveal: Reveal;
  /** Values shorter than this never show their edges. */
  readonly edgeMinLength: number;
  /** Create this file from its template when the folder has a template but no env file. */
  readonly createMissingFile: boolean;
  readonly targetName: string;
  readonly view: View;
  readonly filesShown: number;
  readonly rowsShown: number;
  readonly keyWidth: number;
  readonly syncLabel: string;
  readonly syncAllLabel: string;
  readonly rescanLabel: string;
  readonly openLabel: string;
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
  templateSuffixes: ["example", "sample", "template"],
  ignoreKeys: [],
  secretWords: [
    "secret",
    "token",
    "password",
    "passwd",
    "pass",
    "pwd",
    "apikey",
    "key",
    "private",
    "credential",
    "credentials",
    "auth",
    "salt",
    "signature",
  ],
  maxDepth: 8,
  maxEntries: 20000,
  maxFiles: 200,
  maxFileKiB: 256,
  scanSeconds: 10,
  checkMissing: true,
  checkExtra: true,
  checkEmpty: true,
  checkDuplicates: true,
  checkMalformed: true,
  checkSecrets: true,
  checkTracked: true,
  secretsInUntracked: false,
  minSecretLength: 12,
  minEntropyTenths: 30,
  reveal: "none",
  edgeMinLength: 8,
  createMissingFile: true,
  targetName: ".env",
  view: "issues",
  filesShown: 20,
  rowsShown: 15,
  keyWidth: 48,
  syncLabel: "Add missing keys",
  syncAllLabel: "Add missing keys to every file",
  rescanLabel: "Rescan",
  openLabel: "Open",
  toolRows: 50,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxDepth: [1, 20],
  maxEntries: [100, 200000],
  maxFiles: [1, 1000],
  maxFileKiB: [1, 4096],
  scanSeconds: [0, 600],
  minSecretLength: [4, 200],
  minEntropyTenths: [0, 60],
  edgeMinLength: [4, 64],
  filesShown: [1, 60],
  rowsShown: [3, 100],
  keyWidth: [8, 120],
  toolRows: [5, 100],
};
const FLAGS = [
  "enabled",
  "checkMissing",
  "checkExtra",
  "checkEmpty",
  "checkDuplicates",
  "checkMalformed",
  "checkSecrets",
  "checkTracked",
  "secretsInUntracked",
  "createMissingFile",
] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = { reveal: REVEALS, view: VIEWS };
/** Setting to its longest text. */
const TEXTS: Readonly<Record<string, number>> = {
  targetName: 64,
  syncLabel: 48,
  syncAllLabel: 64,
  rescanLabel: 32,
  openLabel: 32,
};
const LISTS = ["ignore", "templateSuffixes", "ignoreKeys", "secretWords"] as const;

const fail = (why: string) => new Error(`Invalid env-files configuration: ${why}`);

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
  const config = out as unknown as Configuration;
  if (config.targetName.includes("/") || !/^\.env(\.|$)/u.test(config.targetName))
    throw fail("targetName must be a file name starting with .env");
  if (config.templateSuffixes.some((item) => /[/\s]/u.test(item)))
    throw fail("templateSuffixes must be plain suffixes such as example");
  return config;
}
