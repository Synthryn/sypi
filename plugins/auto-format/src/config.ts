export type FileEvent = "edit" | "write";
const FILE_EVENTS: readonly FileEvent[] = ["edit", "write"];
export type ReportMode = "diff" | "summary" | "off";
const REPORT_MODES: readonly ReportMode[] = ["diff", "summary", "off"];

/** Package settings (Settings > Plugins tab > Package settings > Auto-format settings); every field is optional. */
export interface Settings {
  /** Master switch for the automatic run. `/format` and the tool still work when it is off. */
  readonly enabled: boolean;
  /** Which of the agent's file changes trigger a format of that file. */
  readonly events: readonly FileEvent[];
  /**
   * Glob to command: `{"*.py": ["ruff", "format", "{file}"]}`. The first matching glob wins; `{file}`
   * stands for the absolute path (it is appended when missing); an empty list never formats that glob.
   * A glob with no `/` matches a file name anywhere, one with `/` matches from the workspace root.
   */
  readonly mapping: Readonly<Record<string, readonly string[]>>;
  /** Pick a formatter from the project's own configuration when no mapping glob matches. */
  readonly detect: boolean;
  /**
   * Trust the project: prefer a formatter installed in it (`node_modules/.bin`) over the one on PATH,
   * and follow a configuration that can run code.
   */
  readonly preferLocal: boolean;
  /** Files never formatted, in the same glob form as `mapping`. */
  readonly ignore: readonly string[];
  /** Per formatter run, 1-60. After a change the run also has to fit the 5 s the model request waits. */
  readonly timeoutSeconds: number;
  /** Files formatted per batch. */
  readonly maxFiles: number;
  /** Larger files are left alone. */
  readonly maxFileBytes: number;
  /** What the model is told after a reformat: the diff, a one-line summary, or nothing. */
  readonly report: ReportMode;
  /** Characters of the diff the model is shown (the rest is counted, not sent). */
  readonly reportChars: number;
}

export const DEFAULTS: Settings = {
  enabled: true,
  events: FILE_EVENTS,
  mapping: {},
  detect: true,
  // Off until the person says so: a project's own programs are its code.
  preferLocal: false,
  ignore: [
    "**/node_modules/**",
    ".git/**",
    "dist/**",
    "build/**",
    "coverage/**",
    "vendor/**",
    "target/**",
    "*.min.*",
    "*.lock",
    "package-lock.json",
  ],
  timeoutSeconds: 4,
  maxFiles: 8,
  maxFileBytes: 1024 * 1024,
  report: "diff",
  reportChars: 2000,
};

/** The longest an automatic run waits in total: a model request gives its hooks 5 s. */
export const HOOK_BUDGET_MS = 4000;

const RANGES = {
  timeoutSeconds: [1, 60],
  maxFiles: [1, 50],
  maxFileBytes: [1024, 8 * 1024 * 1024],
  reportChars: [200, 6000],
} as const;

const bad = (why: string): never => {
  throw new Error(`Invalid auto-format settings: ${why}`);
};

const globList = (value: unknown, name: string): readonly string[] => {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 256)
  )
    return bad(`${name} must be a list of up to 100 non-empty globs`);
  return value as string[];
};

function mappingOf(value: unknown): Settings["mapping"] {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return bad("mapping must be an object of glob to command");
  const entries = Object.entries(value);
  if (entries.length > 50) bad("mapping holds at most 50 globs");
  for (const [glob, argv] of entries) {
    if (glob === "" || glob.length > 256) bad("a mapping glob is 1-256 characters");
    if (
      !Array.isArray(argv) ||
      argv.length > 32 ||
      argv.some((part) => typeof part !== "string" || part.length > 512 || part.includes("\0")) ||
      (argv.length > 0 && argv[0] === "")
    )
      bad(`mapping "${glob}" must be a command: a list of up to 32 strings, the first non-empty`);
  }
  return Object.fromEntries(entries);
}

/** `null` or absent means all defaults; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!(key in DEFAULTS)) bad(`unknown setting "${key}"`);
  const flag = (key: "enabled" | "detect" | "preferLocal"): boolean => {
    const given = input[key];
    if (given === undefined) return DEFAULTS[key];
    return typeof given === "boolean" ? given : bad(`${key} must be true or false`);
  };
  const whole = (key: keyof typeof RANGES): number => {
    const given = input[key];
    if (given === undefined) return DEFAULTS[key];
    const [min, max] = RANGES[key];
    return typeof given === "number" && Number.isSafeInteger(given) && given >= min && given <= max
      ? given
      : bad(`${key} must be a whole number from ${min} to ${max}`);
  };
  const events = input["events"] ?? DEFAULTS.events;
  if (
    !Array.isArray(events) ||
    events.length > FILE_EVENTS.length ||
    events.some((event) => !FILE_EVENTS.includes(event as FileEvent))
  )
    bad(`events must be a list of ${FILE_EVENTS.join(", ")}`);
  const report = input["report"] ?? DEFAULTS.report;
  if (!REPORT_MODES.includes(report as ReportMode))
    bad(`report must be one of ${REPORT_MODES.join(", ")}`);
  return {
    enabled: flag("enabled"),
    events: events as FileEvent[],
    mapping: input["mapping"] === undefined ? DEFAULTS.mapping : mappingOf(input["mapping"]),
    detect: flag("detect"),
    preferLocal: flag("preferLocal"),
    ignore: input["ignore"] === undefined ? DEFAULTS.ignore : globList(input["ignore"], "ignore"),
    timeoutSeconds: whole("timeoutSeconds"),
    maxFiles: whole("maxFiles"),
    maxFileBytes: whole("maxFileBytes"),
    report: report as ReportMode,
    reportChars: whole("reportChars"),
  };
}

/** A glob as a matcher over a workspace-relative path with `/` separators. */
export function globMatcher(glob: string): (path: string) => boolean {
  const anchored = glob.includes("/");
  const source = glob
    .replace(/^\.?\//u, "")
    .split(/(\*\*\/|\*\*|\*|\?)/u)
    .map((part) =>
      part === "**/"
        ? "(?:.*/)?"
        : part === "**"
          ? ".*"
          : part === "*"
            ? "[^/]*"
            : part === "?"
              ? "[^/]"
              : part.replace(/[.+^${}()|[\]\\]/gu, "\\$&"),
    )
    .join("");
  const whole = new RegExp(`^${source}$`, "u");
  return (path) => {
    const parts = path.split("/");
    // A name glob may hit any path segment; a rooted glob hits the path or a folder above it.
    return anchored
      ? parts.some((_, at) => whole.test(parts.slice(0, at + 1).join("/")))
      : parts.some((part) => whole.test(part));
  };
}
