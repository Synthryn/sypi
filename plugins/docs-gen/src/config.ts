export const LANGUAGES = ["typescript", "javascript", "python", "go", "rust"] as const;
export type Language = (typeof LANGUAGES)[number];

/** The doc comment styles each language offers; the first is the default. */
export const STYLES: Readonly<Record<Language, readonly string[]>> = {
  typescript: ["tsdoc", "jsdoc"],
  javascript: ["jsdoc", "tsdoc"],
  python: ["google", "numpy"],
  go: ["godoc"],
  rust: ["rustdoc"],
};
export type Style = Readonly<Record<Language, string>>;

/** Package settings: the comment style of each language, how much one run touches and what the panel says. */
export interface Configuration {
  /** The doc comment style per language. */
  readonly styles: Style;
  /** Most files one `/docs-gen api <folder>` run drafts or lists. */
  readonly maxFiles: number;
  /** Most symbols one run drafts or lists. */
  readonly maxSymbols: number;
  /** Most bytes read from a workspace file. */
  readonly sampleBytes: number;
  /** Most files `explain` looks at in a folder. */
  readonly explainFiles: number;
  /** Rows of the symbol and structure tables. */
  readonly tableRows: number;
  /** Largest diff preview of a draft, in KiB. */
  readonly diffKiB: number;
  /** Folders (and file names with `*`) no scan enters. */
  readonly ignore: readonly string[];
  /** Whether doc comments are drafted for symbols the language treats as private (`_name`, lower-case Go names). */
  readonly includePrivate: boolean;
  readonly runLabel: string;
  readonly applyAllLabel: string;
  readonly copyLabel: string;
}

const DEFAULTS: Configuration = {
  styles: {
    typescript: "tsdoc",
    javascript: "jsdoc",
    python: "google",
    go: "godoc",
    rust: "rustdoc",
  },
  maxFiles: 8,
  maxSymbols: 200,
  sampleBytes: 65_536,
  explainFiles: 400,
  tableRows: 30,
  diffKiB: 12,
  ignore: [".git", "node_modules", "dist", "build", "target", "vendor", "__pycache__", ".venv"],
  includePrivate: false,
  runLabel: "Draft again",
  applyAllLabel: "Apply all drafts",
  copyLabel: "Copy draft",
};
type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxFiles: [1, 40],
  maxSymbols: [1, 1000],
  sampleBytes: [1024, 1_048_576],
  explainFiles: [10, 5000],
  tableRows: [1, 60],
  diffKiB: [1, 64],
};
const LABELS = ["runLabel", "applyAllLabel", "copyLabel"] as const;
const KNOWN = [...Object.keys(RANGES), ...LABELS, "styles", "ignore", "includePrivate"];

function bad(what: string): never {
  throw new Error(`Invalid docs-gen configuration: ${what}`);
}

/** The settings object, or the defaults while nothing is set. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of LABELS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 60 || /[\r\n]/u.test(given))
      bad(`${key} must be single-line text of at most 60 characters`);
    out[key] = given;
  }
  const styles = input["styles"];
  if (styles !== undefined) {
    if (styles === null || typeof styles !== "object" || Array.isArray(styles))
      return bad("styles must be an object keyed by language");
    const chosen = { ...DEFAULTS.styles };
    for (const [name, style] of Object.entries(styles)) {
      const language = LANGUAGES.find((known) => known === name);
      if (language === undefined) return bad(`styles has an unknown language ${name}`);
      const allowed = STYLES[language];
      if (typeof style !== "string" || !allowed.includes(style))
        bad(`styles.${name} must be one of: ${allowed.join(", ")}`);
      chosen[language] = style;
    }
    out["styles"] = chosen;
  }
  const ignore = input["ignore"];
  if (ignore !== undefined) {
    if (
      !Array.isArray(ignore) ||
      ignore.length > 64 ||
      ignore.some((name) => typeof name !== "string" || !/^[\w.*-]{1,80}$/u.test(name))
    )
      bad("ignore must be a list of at most 64 names (letters, digits, . _ - and *)");
    out["ignore"] = ignore;
  }
  const priv = input["includePrivate"];
  if (priv !== undefined) {
    if (typeof priv !== "boolean") bad("includePrivate must be true or false");
    out["includePrivate"] = priv;
  }
  return out;
}
