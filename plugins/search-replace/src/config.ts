export const ENGINES = ["auto", "ripgrep", "builtin"] as const;
export const APPROVALS = ["file", "batch"] as const;
export type Engine = (typeof ENGINES)[number];
export type Approvals = (typeof APPROVALS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** `auto` uses ripgrep when it is installed; `builtin` never starts it; `ripgrep` fails without it. */
  readonly engine: Engine;
  /** Names (or `*` patterns) of folders and files never entered. */
  readonly ignore: readonly string[];
  readonly includeHidden: boolean;
  readonly respectGitignore: boolean;
  readonly maxFileKiB: number;
  /** Files and folders the built-in walker looks at, at most. */
  readonly maxEntries: number;
  readonly maxMatches: number;
  readonly maxMatchesPerFile: number;
  /** Lines longer than this are not searched (minified bundles). */
  readonly maxLineChars: number;
  readonly timeoutSeconds: number;
  readonly defaultRegex: boolean;
  readonly defaultCase: boolean;
  readonly defaultWord: boolean;
  readonly replaceOpen: boolean;
  /** Show the include and exclude fields in a new panel. */
  readonly filtersOpen: boolean;
  /** `file`: a refusal stops the rest; `batch`: every selected file is planned first and a refusal skips only that file. */
  readonly approvals: Approvals;
  readonly filesShown: number;
  readonly linesShown: number;
  readonly previewChars: number;
  readonly diffKiB: number;
  readonly highlightOpen: string;
  readonly highlightClose: string;
  readonly searchLabel: string;
  readonly includeLabel: string;
  readonly excludeLabel: string;
  readonly replaceLabel: string;
  readonly regexLabel: string;
  readonly caseLabel: string;
  readonly wordLabel: string;
  readonly replaceToggleLabel: string;
  readonly filtersLabel: string;
  readonly applyLabel: string;
  readonly openLabel: string;
  readonly prevLabel: string;
  readonly nextLabel: string;
  readonly onText: string;
  readonly offText: string;
  readonly includedText: string;
  readonly skippedText: string;
  /** Matches the model's `search.text` returns at most. */
  readonly toolRows: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  engine: "auto",
  ignore: [".git", "node_modules"],
  includeHidden: false,
  respectGitignore: true,
  maxFileKiB: 1024,
  maxEntries: 50000,
  maxMatches: 1000,
  maxMatchesPerFile: 200,
  maxLineChars: 2000,
  timeoutSeconds: 10,
  defaultRegex: false,
  defaultCase: false,
  defaultWord: false,
  replaceOpen: false,
  filtersOpen: false,
  approvals: "file",
  filesShown: 8,
  linesShown: 5,
  previewChars: 120,
  diffKiB: 6,
  highlightOpen: "«",
  highlightClose: "»",
  searchLabel: "Search",
  includeLabel: "Files to include (globs)",
  excludeLabel: "Files to exclude (globs)",
  replaceLabel: "Replace with",
  regexLabel: "Regex",
  caseLabel: "Match case",
  wordLabel: "Whole word",
  replaceToggleLabel: "Replace",
  filtersLabel: "Filters",
  applyLabel: "Replace in selected files",
  openLabel: "Open at line",
  prevLabel: "Previous files",
  nextLabel: "Next files",
  onText: "on",
  offText: "off",
  includedText: "Included",
  skippedText: "Skipped",
  toolRows: 50,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxFileKiB: [1, 1024],
  maxEntries: [100, 500000],
  maxMatches: [10, 10000],
  maxMatchesPerFile: [1, 1000],
  maxLineChars: [200, 20000],
  timeoutSeconds: [1, 120],
  filesShown: [1, 15],
  linesShown: [1, 10],
  previewChars: [40, 300],
  diffKiB: [1, 24],
  toolRows: [5, 100],
};
const FLAGS = [
  "enabled",
  "includeHidden",
  "respectGitignore",
  "defaultRegex",
  "defaultCase",
  "defaultWord",
  "replaceOpen",
  "filtersOpen",
] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = {
  engine: ENGINES,
  approvals: APPROVALS,
};
/** Setting to its longest text. */
const TEXTS: Readonly<Record<string, number>> = {
  highlightOpen: 8,
  highlightClose: 8,
  searchLabel: 48,
  includeLabel: 48,
  excludeLabel: 48,
  replaceLabel: 48,
  regexLabel: 32,
  caseLabel: 32,
  wordLabel: 32,
  replaceToggleLabel: 32,
  filtersLabel: 32,
  applyLabel: 48,
  openLabel: 32,
  prevLabel: 32,
  nextLabel: 32,
  onText: 12,
  offText: 12,
  includedText: 24,
  skippedText: 24,
};

const fail = (why: string) => new Error(`Invalid search-replace configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...Object.keys(CHOICES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    "ignore",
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
  const ignore = input["ignore"];
  if (ignore !== undefined) {
    if (
      !Array.isArray(ignore) ||
      ignore.length > 64 ||
      ignore.some((item) => typeof item !== "string" || item === "" || item.length > 100)
    )
      throw fail("ignore must be a list of up to 64 short strings");
    out["ignore"] = ignore;
  }
  return out as unknown as Configuration;
}
