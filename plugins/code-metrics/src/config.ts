import { LANGUAGE_IDS } from "./languages.ts";

export const CHARTS = ["hotspots", "languages", "complexity"] as const;
export type Chart = (typeof CHARTS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the tool and the panel work at all. */
  readonly enabled: boolean;
  /** Language ids that are measured (see the README for the list). */
  readonly languages: readonly string[];
  /** Workspace-relative globs (`*`, `**`, `?`); empty `include` means every file. */
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  /** Files measured at most, and the size past which a file is skipped. */
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  /** The git window for churn, in days, and the most commits read from it. */
  readonly churnDays: number;
  readonly maxCommits: number;
  /** A file's complexity for the hotspot score: its most complex function or the sum of its functions. */
  readonly complexity: "max" | "total";
  /** A file's churn for the hotspot score: commits that touched it or lines changed. */
  readonly churn: "commits" | "lines";
  /** A function at or past `warnAt` is shown as a warning, at or past `dangerAt` as a problem. */
  readonly warnAt: number;
  readonly dangerAt: number;
  /** Rows of the hotspot table, the language table and one file's function table. */
  readonly topRows: number;
  readonly languageRows: number;
  readonly functionRows: number;
  /** The most rows one tool answer lists. */
  readonly listRows: number;
  /** "Open at line" buttons for a file's most complex functions. */
  readonly openButtons: number;
  /** The chart the panel opens with. */
  readonly chart: Chart;
  /** Draw the chart as a picture; off gives a table only. */
  readonly image: boolean;
  readonly chartRows: number;
  readonly chartWidth: number;
  readonly rowHeight: number;
  readonly theme: "dark" | "light";
  /** Bar colours as #rrggbb: below `warnAt`, at it, at `dangerAt`, and language bars. */
  readonly okColor: string;
  readonly warnColor: string;
  readonly dangerColor: string;
  readonly languageColor: string;
  /** Chart pictures kept in the plugin's data folder; the oldest go first. */
  readonly keepImages: number;
  /** Text put in the message by the refactor button: `{file}`, `{function}`, `{line}`, `{complexity}`. */
  readonly refactorPrompt: string;
  readonly refactorLabel: string;
  /** Button text; `{function}` and `{line}` are filled in on the open buttons. */
  readonly openFileLabel: string;
  readonly openFunctionLabel: string;
  readonly copyLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  languages: LANGUAGE_IDS,
  include: [],
  exclude: [
    "**/node_modules/**",
    "**/dist/**",
    "**/build/**",
    "**/vendor/**",
    "**/target/**",
    "**/.venv/**",
    "**/*.min.*",
    "**/*.d.ts",
  ],
  maxFiles: 5000,
  maxFileKiB: 512,
  churnDays: 90,
  maxCommits: 5000,
  complexity: "max",
  churn: "commits",
  warnAt: 10,
  dangerAt: 20,
  topRows: 10,
  languageRows: 12,
  functionRows: 15,
  listRows: 100,
  openButtons: 3,
  chart: "hotspots",
  image: true,
  chartRows: 10,
  chartWidth: 560,
  rowHeight: 30,
  theme: "dark",
  okColor: "#58c08a",
  warnColor: "#e0a030",
  dangerColor: "#e0607e",
  languageColor: "#4f9cf9",
  keepImages: 4,
  refactorPrompt:
    "Refactor {function} in {file} (line {line}, cyclomatic complexity {complexity}): split it into smaller functions without changing behaviour, and keep the tests passing.",
  refactorLabel: "Ask the agent to refactor this",
  openFileLabel: "Open in the editor",
  openFunctionLabel: "Open {function} at line {line}",
  copyLabel: "Copy path",
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxFiles: [100, 50000],
  maxFileKiB: [4, 4096],
  churnDays: [1, 3650],
  maxCommits: [10, 50000],
  warnAt: [2, 200],
  dangerAt: [3, 400],
  topRows: [1, 50],
  languageRows: [1, 30],
  functionRows: [1, 60],
  listRows: [5, 400],
  openButtons: [0, 8],
  chartRows: [3, 24],
  chartWidth: [360, 1400],
  rowHeight: [20, 60],
  keepImages: [1, 20],
};
const FLAGS = ["enabled", "image"] as const;
const ENUMS: Readonly<Record<string, readonly string[]>> = {
  complexity: ["max", "total"],
  churn: ["commits", "lines"],
  chart: CHARTS,
  theme: ["dark", "light"],
};
const COLORS = ["okColor", "warnColor", "dangerColor", "languageColor"] as const;
const TEXTS = [
  "refactorPrompt",
  "refactorLabel",
  "openFileLabel",
  "openFunctionLabel",
  "copyLabel",
] as const;
const GLOBS = ["include", "exclude"] as const;
const TEXT_BYTES = 400;

const fail = (why: string) => new Error(`Invalid code-metrics configuration: ${why}`);
// oxlint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/u;

/** A list of at most `max` strings that pass `ok`. */
function list(
  given: unknown,
  key: string,
  max: number,
  ok: (entry: string) => boolean,
  say: string,
) {
  if (
    !Array.isArray(given) ||
    given.length > max ||
    given.some((entry) => typeof entry !== "string" || !ok(entry))
  )
    throw fail(`${key} must be at most ${max} ${say}`);
  return given as string[];
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...Object.keys(ENUMS),
    ...FLAGS,
    ...COLORS,
    ...TEXTS,
    ...GLOBS,
    "languages",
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
  for (const [key, allowed] of Object.entries(ENUMS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !allowed.includes(given))
      throw fail(`${key} must be ${allowed.join(" or ")}`);
    out[key] = given;
  }
  for (const key of COLORS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !/^#[0-9a-fA-F]{6}$/u.test(given))
      throw fail(`${key} must be a colour like #4f9cf9`);
    out[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      typeof given !== "string" ||
      given.trim() === "" ||
      Buffer.byteLength(given) > TEXT_BYTES ||
      CONTROL.test(given)
    )
      throw fail(`${key} must be 1 to ${TEXT_BYTES} bytes of text`);
    out[key] = given;
  }
  for (const key of GLOBS) {
    const given = input[key];
    if (given === undefined) continue;
    out[key] = list(
      given,
      key,
      32,
      (entry) => entry.trim() !== "" && entry.length <= 200 && !CONTROL.test(entry),
      "globs of at most 200 characters",
    );
  }
  if (input["languages"] !== undefined)
    out["languages"] = [
      ...new Set(
        list(
          input["languages"],
          "languages",
          LANGUAGE_IDS.length,
          (entry) => LANGUAGE_IDS.includes(entry),
          `of ${LANGUAGE_IDS.join(", ")}`,
        ),
      ),
    ];
  if ((out["warnAt"] as number) >= (out["dangerAt"] as number))
    throw fail("warnAt must be lower than dangerAt");
  return out as unknown as Configuration;
}
