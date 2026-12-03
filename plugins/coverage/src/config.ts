export const SORTS = ["uncovered", "percent", "path"] as const;
export type Sort = (typeof SORTS)[number];

/** Package settings (Settings > Plugins tab > Package settings > Coverage settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Where reports are looked for, relative to the workspace; the newest one found is read. */
  readonly reports: readonly string[];
  /** The command that produces a report, as a program and its arguments (no shell). Empty: none. */
  readonly command: readonly string[];
  /** Folders searched for the command and git before PATH and the usual ones. */
  readonly path: readonly string[];
  /** Names of environment variables the command inherits; it otherwise gets a small fixed environment. */
  readonly passEnv: readonly string[];
  /** A command still going after this is stopped. */
  readonly timeoutSeconds: number;
  /** Whether diff coverage (changed lines against the base) is worked out. */
  readonly diff: boolean;
  /** The base the changes are measured against: `auto` (the merge base with upstream, main or master, else HEAD) or a git ref. */
  readonly diffBase: string;
  /** At or above this percent a figure reads good; below it and at or above `warnPercent` it reads middling. */
  readonly goodPercent: number;
  readonly warnPercent: number;
  readonly sort: Sort;
  /** Files a tool result lists when the call gives no limit. */
  readonly reportFiles: number;
  /** Files in the panel's table. */
  readonly panelFiles: number;
  /** Look-at buttons under the table. */
  readonly panelPicks: number;
  /** Changed files in the panel's diff table. */
  readonly panelDiffFiles: number;
  /** Lines of source around each uncovered range in the drill-down. */
  readonly contextLines: number;
  /** Lines the drill-down's code block holds at most. */
  readonly maxCodeLines: number;
  /** Uncovered ranges a tool result lists at most. */
  readonly rangeLimit: number;
  /** Bytes of text in a result. */
  readonly outputBytes: number;
  readonly maxReportBytes: number;
  readonly maxSourceBytes: number;
  readonly goodGlyph: string;
  readonly okGlyph: string;
  readonly badGlyph: string;
  /** The gutter mark of an uncovered line and of any other line in the code block. */
  readonly uncoveredMark: string;
  readonly coveredMark: string;
  /** Text of a progress bar; {name} {percent} {covered} {total} are replaced. */
  readonly barLabel: string;
  /** The message the ask button puts in the composer; {file} {ranges} {percent} {count} are replaced. */
  readonly askTemplate: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  reports: [
    "coverage/lcov.info",
    "lcov.info",
    "coverage/coverage-final.json",
    "coverage/coverage-summary.json",
    "coverage/cobertura-coverage.xml",
    "cobertura.xml",
    "coverage.xml",
    "coverage.json",
    "coverage/coverage.json",
    "coverage.out",
    "cover.out",
  ],
  command: [],
  path: [],
  passEnv: [],
  timeoutSeconds: 600,
  diff: true,
  diffBase: "auto",
  goodPercent: 80,
  warnPercent: 50,
  sort: "uncovered",
  reportFiles: 20,
  panelFiles: 12,
  panelPicks: 8,
  panelDiffFiles: 8,
  contextLines: 2,
  maxCodeLines: 80,
  rangeLimit: 60,
  outputBytes: 24000,
  maxReportBytes: 50_000_000,
  maxSourceBytes: 1_000_000,
  goodGlyph: "✓",
  okGlyph: "▲",
  badGlyph: "✗",
  uncoveredMark: "!",
  coveredMark: " ",
  barLabel: "{name} {percent}% ({covered}/{total})",
  askTemplate: "Write tests that cover lines {ranges} of {file} ({percent}% covered now).",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  timeoutSeconds: [1, 3600],
  goodPercent: [1, 100],
  warnPercent: [0, 99],
  reportFiles: [1, 200],
  panelFiles: [1, 60],
  panelPicks: [0, 12],
  panelDiffFiles: [1, 30],
  contextLines: [0, 20],
  maxCodeLines: [10, 400],
  rangeLimit: [1, 200],
  outputBytes: [1000, 64000],
  maxReportBytes: [10_000, 200_000_000],
  maxSourceBytes: [10_000, 10_000_000],
};
const FLAGS = ["enabled", "diff"] as const;
/** Free text settings and the longest each may be. */
const TEXTS = {
  goodGlyph: 4,
  okGlyph: 4,
  badGlyph: 4,
  uncoveredMark: 2,
  coveredMark: 2,
  barLabel: 100,
  askTemplate: 300,
} as const satisfies Partial<Record<keyof Configuration, number>>;
const LISTS = ["reports", "command", "path", "passEnv"] as const;

/** Whether text is a single printable line (no control characters). */
export const isSingleLine = (value: string): boolean =>
  Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 127,
  );

const fail = (why: string) => new Error(`Invalid coverage configuration: ${why}`);

function listOf(key: (typeof LISTS)[number], given: unknown): string[] {
  const max = key === "command" ? 32 : key === "passEnv" ? 50 : 32;
  if (
    !Array.isArray(given) ||
    given.length > max ||
    given.some((item) => typeof item !== "string" || item.length > 300 || !isSingleLine(item))
  )
    throw fail(`${key} must be a list of up to ${max} one-line texts of up to 300 characters`);
  const list = given as string[];
  if (key === "command" && list.length > 0 && (list[0] === "" || list[0]?.startsWith("-")))
    throw fail("command must start with a program");
  if (
    key === "reports" &&
    list.some((item) => item === "" || item.startsWith("/") || item.split("/").includes(".."))
  )
    throw fail("reports are paths inside the workspace");
  if (key === "path" && list.some((item) => !item.startsWith("/")))
    throw fail("path must be a list of absolute folders");
  if (key === "passEnv" && list.some((name) => !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(name)))
    throw fail("passEnv must be a list of environment variable names");
  return list;
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    ...LISTS,
    "sort",
    "diffBase",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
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
  for (const [key, max] of Object.entries(TEXTS) as [keyof typeof TEXTS, number][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > max || !isSingleLine(given))
      throw fail(`${key} must be one line of up to ${max} characters`);
    out[key] = given;
  }
  for (const key of LISTS) if (input[key] !== undefined) out[key] = listOf(key, input[key]);
  const sort = input["sort"];
  if (sort !== undefined) {
    const chosen = SORTS.find((name) => name === sort);
    if (chosen === undefined) throw fail(`sort must be one of ${SORTS.join(", ")}`);
    out["sort"] = chosen;
  }
  const base = input["diffBase"];
  if (base !== undefined) {
    if (
      typeof base !== "string" ||
      (base !== "auto" && !/^[\w./@{}~^][\w./@{}~^-]{0,99}$/u.test(base))
    )
      throw fail("diffBase must be auto or a git ref");
    out["diffBase"] = base;
  }
  if (out.warnPercent >= out.goodPercent) throw fail("warnPercent must be below goodPercent");
  return out;
}
