export const VIEWS = ["missing", "extra", "placeholders", "unused", "undefined"] as const;
export const SYNC_MODES = ["copy", "empty", "translate"] as const;
export const STATUS_MODES = ["percent", "missing", "off"] as const;
export type View = (typeof VIEWS)[number];
export type SyncMode = (typeof SYNC_MODES)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** The locale every other one is measured against. */
  readonly sourceLocale: string;
  /** Folder names whose files are locale files (json, yaml) below them. */
  readonly localeDirs: readonly string[];
  /** Extra locale files: paths with `*` (inside a folder) and `**` (any depth). */
  readonly extraFiles: readonly string[];
  /** Names (or `*` patterns) of files and folders never read, besides what git ignores. */
  readonly ignore: readonly string[];
  /** Extensions of the code files scanned for translation calls. */
  readonly codeExtensions: readonly string[];
  /** Function names whose first string argument is a key: `t("a.b")`. */
  readonly functions: readonly string[];
  /** Extra regular expressions; group 1 is the key. */
  readonly patterns: readonly string[];
  /** Keys never reported unused or undefined (`*` matches anything), e.g. keys built at run time. */
  readonly ignoreKeys: readonly string[];
  /** Treat `key_one`, `key_other` ... as one key, since languages have different plural forms. */
  readonly pluralSuffixes: boolean;
  /** An empty translation counts as missing. */
  readonly emptyIsMissing: boolean;
  /** A .po entry marked fuzzy counts as missing. */
  readonly fuzzyIsMissing: boolean;
  readonly checkPlaceholders: boolean;
  readonly checkUnused: boolean;
  /** Report keys the code uses that the source locale does not define. */
  readonly checkUndefined: boolean;
  readonly checkExtra: boolean;
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  /** Keys read per locale at most. */
  readonly maxKeys: number;
  /** Seconds a finished scan is reused; Rescan and a changed setting scan again at once. */
  readonly scanSeconds: number;
  /** What a sync puts in for a missing key. */
  readonly syncMode: SyncMode;
  /** Text put before a source copy so it stands out as untranslated. */
  readonly copyPrefix: string;
  /** Keys one sync adds at most. */
  readonly syncKeys: number;
  /** The child role that translates (mode `translate`). */
  readonly translateRole: string;
  /** Keys sent to the translator in one request. */
  readonly translateBatch: number;
  readonly view: View;
  readonly rowsShown: number;
  readonly localesShown: number;
  readonly keyWidth: number;
  readonly textWidth: number;
  /** The text on a locale's bar: {code} {name} {percent} {done} {total} {missing}. */
  readonly barLabel: string;
  readonly syncLabel: string;
  readonly translateLabel: string;
  readonly rescanLabel: string;
  readonly openLabel: string;
  readonly status: (typeof STATUS_MODES)[number];
  readonly statusLabel: string;
  /** The status turns warning below this percentage, danger below the next one; 0 never. */
  readonly statusWarnBelow: number;
  readonly statusDangerBelow: number;
  /** Rows the tools return at most. */
  readonly toolRows: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  sourceLocale: "en",
  localeDirs: [
    "locales",
    "locale",
    "i18n",
    "lang",
    "langs",
    "languages",
    "translations",
    "messages",
    "l10n",
    "intl",
  ],
  extraFiles: [],
  ignore: ["node_modules", "dist", "build", "vendor", "coverage", "*.min.js"],
  codeExtensions: [
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "vue",
    "svelte",
    "astro",
    "html",
    "erb",
    "haml",
    "slim",
    "rb",
    "py",
    "php",
    "java",
    "kt",
    "swift",
    "go",
    "cs",
    "dart",
  ],
  functions: [
    "t",
    "$t",
    "$tc",
    "tc",
    "te",
    "i18n.t",
    "I18n.t",
    "i18next.t",
    "translate",
    "formatMessage",
    "gettext",
    "ngettext",
    "_",
  ],
  patterns: [],
  ignoreKeys: [],
  pluralSuffixes: true,
  emptyIsMissing: true,
  fuzzyIsMissing: true,
  checkPlaceholders: true,
  checkUnused: true,
  checkUndefined: true,
  checkExtra: true,
  maxFiles: 8000,
  maxFileKiB: 512,
  maxKeys: 20000,
  scanSeconds: 10,
  syncMode: "copy",
  copyPrefix: "",
  syncKeys: 200,
  translateRole: "translator",
  translateBatch: 40,
  view: "missing",
  rowsShown: 12,
  localesShown: 24,
  keyWidth: 60,
  textWidth: 80,
  barLabel: "{name} ({code}) · {percent}% · {missing} missing",
  syncLabel: "Add missing keys",
  translateLabel: "Translate with the agent",
  rescanLabel: "Rescan",
  openLabel: "Open",
  status: "percent",
  statusLabel: "i18n",
  statusWarnBelow: 100,
  statusDangerBelow: 50,
  toolRows: 50,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxFiles: [100, 50000],
  maxFileKiB: [4, 4096],
  maxKeys: [100, 200000],
  scanSeconds: [0, 600],
  syncKeys: [1, 1000],
  translateBatch: [1, 200],
  rowsShown: [3, 50],
  localesShown: [3, 30],
  keyWidth: [8, 200],
  textWidth: [8, 300],
  statusWarnBelow: [0, 100],
  statusDangerBelow: [0, 100],
  toolRows: [5, 100],
};
const FLAGS = [
  "enabled",
  "pluralSuffixes",
  "emptyIsMissing",
  "fuzzyIsMissing",
  "checkPlaceholders",
  "checkUnused",
  "checkUndefined",
  "checkExtra",
] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = {
  syncMode: SYNC_MODES,
  view: VIEWS,
  status: STATUS_MODES,
};
/** Setting to its longest text; some may be empty. */
const TEXTS: Readonly<Record<string, number>> = {
  sourceLocale: 32,
  copyPrefix: 32,
  translateRole: 64,
  barLabel: 200,
  syncLabel: 48,
  translateLabel: 48,
  rescanLabel: 32,
  openLabel: 32,
  statusLabel: 24,
};
const EMPTY_OK = ["copyPrefix"];
const LISTS = [
  "localeDirs",
  "extraFiles",
  "ignore",
  "codeExtensions",
  "functions",
  "patterns",
  "ignoreKeys",
] as const;

const fail = (why: string) => new Error(`Invalid i18n configuration: ${why}`);

function words(value: unknown, key: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 200)
  )
    throw fail(`${key} must be a list of up to 64 short strings`);
  return value as string[];
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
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
    if (
      typeof given !== "string" ||
      given.length > max ||
      (given === "" && !EMPTY_OK.includes(key))
    )
      throw fail(`${key} must be text of up to ${max} characters`);
    out[key] = given;
  }
  for (const key of LISTS) if (input[key] !== undefined) out[key] = words(input[key], key);
  const config = out as unknown as Configuration;
  for (const pattern of config.patterns)
    try {
      RegExp(pattern, "u");
    } catch {
      throw fail(`patterns: ${pattern} is not a valid regular expression`);
    }
  if (config.statusDangerBelow > config.statusWarnBelow && config.statusWarnBelow > 0)
    throw fail("statusDangerBelow must not exceed statusWarnBelow");
  return config;
}
