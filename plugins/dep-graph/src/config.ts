/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export type Language = "ts" | "py" | "go" | "rs";
export type Direction = "in" | "out" | "both";

export interface Configuration {
  /** Whether the tool and the panel work at all. */
  readonly enabled: boolean;
  /** Levels followed from the focused file, in and out; a call may ask for fewer or more up to `maxDepth`. */
  readonly depth: number;
  readonly maxDepth: number;
  /** What the panel follows from the focused file. */
  readonly direction: Direction;
  /** Languages whose imports are read: `ts` covers JavaScript too. */
  readonly languages: readonly Language[];
  /** Workspace-relative globs (`*`, `**`, `?`); empty `include` means every file. */
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  /** Files nothing imports on purpose (entry points, tests); they are left out of the orphan list. */
  readonly entryPoints: readonly string[];
  /** Files read at most, and the size past which a file is skipped. */
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  /** Rows of the most-depended-on table, of the cycle list and of the orphan list. */
  readonly topRows: number;
  readonly cycleRows: number;
  readonly orphanRows: number;
  /** Files listed in one column of the picture, and per side in a text answer. */
  readonly nodesPerColumn: number;
  readonly listFiles: number;
  /** Draw the focused neighbourhood as a picture; off gives indented text. */
  readonly image: boolean;
  readonly columnWidth: number;
  readonly rowHeight: number;
  readonly theme: "dark" | "light";
  /** Picture colours as #rrggbb: the focused file, what imports it, what it imports, cycle members. */
  readonly focusColor: string;
  readonly dependentColor: string;
  readonly dependencyColor: string;
  readonly cycleColor: string;
  /** Graph pictures kept in the plugin's data folder; the oldest go first. */
  readonly keepImages: number;
  /** Text put in the message by the impact button; `{file}` is filled in. */
  readonly impactPrompt: string;
  readonly impactLabel: string;
  readonly copyLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  depth: 2,
  maxDepth: 6,
  direction: "both",
  languages: ["ts", "py", "go", "rs"],
  include: [],
  exclude: [
    "**/node_modules/**",
    "**/dist/**",
    "**/build/**",
    "**/vendor/**",
    "**/target/**",
    "**/.venv/**",
    "**/*.d.ts",
  ],
  entryPoints: [
    "**/main.*",
    "**/index.*",
    "**/__main__.py",
    "**/__init__.py",
    "**/lib.rs",
    "**/*.test.*",
    "**/*.spec.*",
    "**/*_test.*",
    "**/test_*.py",
    "**/conftest.py",
  ],
  maxFiles: 5000,
  maxFileKiB: 512,
  topRows: 10,
  cycleRows: 8,
  orphanRows: 20,
  nodesPerColumn: 12,
  listFiles: 100,
  image: true,
  columnWidth: 210,
  rowHeight: 40,
  theme: "dark",
  focusColor: "#e0a030",
  dependentColor: "#58c08a",
  dependencyColor: "#4f9cf9",
  cycleColor: "#e0607e",
  keepImages: 4,
  impactPrompt:
    "What breaks if I change {file}? Check its dependents with deps.query (direction in) and tell me which tests and callers to re-run.",
  impactLabel: "Ask what breaks",
  copyLabel: "Copy path",
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  depth: [1, 6],
  maxDepth: [1, 12],
  maxFiles: [100, 50000],
  maxFileKiB: [4, 4096],
  topRows: [1, 30],
  cycleRows: [0, 30],
  orphanRows: [0, 60],
  nodesPerColumn: [3, 30],
  listFiles: [5, 400],
  columnWidth: [150, 500],
  rowHeight: [24, 64],
  keepImages: [1, 20],
};
const FLAGS = ["enabled", "image"] as const;
const ENUMS: Readonly<Record<string, readonly string[]>> = {
  direction: ["in", "out", "both"],
  theme: ["dark", "light"],
};
const COLORS = ["focusColor", "dependentColor", "dependencyColor", "cycleColor"] as const;
const TEXTS = ["impactPrompt", "impactLabel", "copyLabel"] as const;
const GLOBS = ["include", "exclude", "entryPoints"] as const;
const LANGUAGES: readonly string[] = ["ts", "py", "go", "rs"];
const TEXT_BYTES = 400;

const fail = (why: string) => new Error(`Invalid dep-graph configuration: ${why}`);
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
  if (input["languages"] !== undefined) {
    const languages = list(
      input["languages"],
      "languages",
      4,
      (entry) => LANGUAGES.includes(entry),
      "of ts, py, go, rs",
    );
    out["languages"] = [...new Set(languages)];
  }
  if ((out["depth"] as number) > (out["maxDepth"] as number))
    throw fail("depth cannot be more than maxDepth");
  return out as unknown as Configuration;
}
