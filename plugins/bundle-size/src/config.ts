/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export type Units = "binary" | "decimal";

export interface Configuration {
  /** Whether the tool and the panel work at all. */
  readonly enabled: boolean;
  /** Bundler stats files looked for, in order, when no source is named; the first readable one wins. */
  readonly statsFiles: readonly string[];
  /** Build folders measured (with real gzip and brotli) when no stats file is found. */
  readonly distDirs: readonly string[];
  /** Files with these endings are left out of the totals (source maps). */
  readonly ignoreExtensions: readonly string[];
  /** Largest stats file read, files listed in a folder, and the largest file compressed, in MiB. */
  readonly maxStatsMiB: number;
  readonly maxFiles: number;
  readonly maxCompressMiB: number;
  /** Brotli quality 1-11; 11 matches what a CDN usually serves and is the slowest. */
  readonly brotliQuality: number;
  /** `binary` shows KiB/MiB (1024), `decimal` kB/MB (1000). */
  readonly units: Units;
  /** Rows of the largest-modules, duplicates, changes and output-files tables. */
  readonly topModules: number;
  readonly topDuplicates: number;
  readonly topChanges: number;
  readonly topFiles: number;
  /** Folder levels that make a treemap group for modules outside node_modules. */
  readonly groupDepth: number;
  /** Budgets in KiB (0 is off): the whole bundle, gzip, brotli, and any single module. */
  readonly budgetTotalKiB: number;
  readonly budgetGzipKiB: number;
  readonly budgetBrotliKiB: number;
  readonly budgetModuleKiB: number;
  /** Largest growth of the total against the saved baseline, in percent (0 is off). */
  readonly maxGrowthPercent: number;
  /** Draw the treemap as a picture; off gives a text list of the biggest groups. */
  readonly image: boolean;
  readonly imageWidth: number;
  readonly imageHeight: number;
  /** Tiles drawn at most; the rest of a group is one "small" tile. */
  readonly maxTiles: number;
  /** Height of a label's capital letters in pixels. */
  readonly labelPixels: number;
  readonly theme: "dark" | "light";
  /** Group colours as #rrggbb, used in turn, biggest group first. */
  readonly palette: readonly string[];
  /** Outline of a module that grew, and of one that shrank, against the baseline. */
  readonly regressionColor: string;
  readonly improvementColor: string;
  /** Treemap pictures kept in the plugin's data folder; the oldest go first. */
  readonly keepImages: number;
  /** Text put in the message by the ask button, and the button texts. */
  readonly askPrompt: string;
  readonly askLabel: string;
  readonly saveLabel: string;
  readonly clearLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  statsFiles: [
    "meta.json",
    "metafile.json",
    "stats.json",
    "bundle-stats.json",
    "dist/meta.json",
    "dist/metafile.json",
    "dist/stats.json",
    "build/meta.json",
    "build/stats.json",
    "stats/stats.json",
  ],
  distDirs: ["dist", "build", "out", ".output/public"],
  ignoreExtensions: [".map"],
  maxStatsMiB: 32,
  maxFiles: 5000,
  maxCompressMiB: 16,
  brotliQuality: 11,
  units: "binary",
  topModules: 12,
  topDuplicates: 10,
  topChanges: 10,
  topFiles: 8,
  groupDepth: 2,
  budgetTotalKiB: 0,
  budgetGzipKiB: 0,
  budgetBrotliKiB: 0,
  budgetModuleKiB: 0,
  maxGrowthPercent: 5,
  image: true,
  imageWidth: 880,
  imageHeight: 400,
  maxTiles: 300,
  labelPixels: 9,
  theme: "dark",
  palette: ["#4f9cf9", "#58c08a", "#e0a030", "#b085f5", "#e0607e", "#3cc4c4", "#d98a5f", "#8fb04c"],
  regressionColor: "#ff4d4d",
  improvementColor: "#5be37d",
  keepImages: 4,
  askPrompt:
    "Which modules make my bundle big? Run bundle.report and suggest the cheapest cuts: duplicated packages first, then the largest modules.",
  askLabel: "Ask what to cut",
  saveLabel: "Save as baseline",
  clearLabel: "Clear baseline",
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxStatsMiB: [1, 256],
  maxFiles: [10, 20000],
  maxCompressMiB: [1, 128],
  brotliQuality: [1, 11],
  topModules: [1, 50],
  topDuplicates: [0, 30],
  topChanges: [0, 30],
  topFiles: [0, 30],
  groupDepth: [1, 4],
  budgetTotalKiB: [0, 10_000_000],
  budgetGzipKiB: [0, 10_000_000],
  budgetBrotliKiB: [0, 10_000_000],
  budgetModuleKiB: [0, 10_000_000],
  maxGrowthPercent: [0, 1000],
  imageWidth: [300, 1600],
  imageHeight: [160, 1000],
  maxTiles: [20, 2000],
  labelPixels: [6, 20],
  keepImages: [1, 20],
};
const FLAGS = ["enabled", "image"] as const;
const ENUMS: Readonly<Record<string, readonly string[]>> = {
  units: ["binary", "decimal"],
  theme: ["dark", "light"],
};
const COLORS = ["regressionColor", "improvementColor"] as const;
const TEXTS = ["askPrompt", "askLabel", "saveLabel", "clearLabel"] as const;
const TEXT_BYTES = 400;

const fail = (why: string) => new Error(`Invalid bundle-size configuration: ${why}`);
// oxlint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/u;
const COLOR = /^#[0-9a-fA-F]{6}$/u;

/** A list of `min` to `max` strings that pass `ok`. */
function list(
  given: unknown,
  key: string,
  [min, max]: readonly [number, number],
  ok: (entry: string) => boolean,
  say: string,
) {
  if (
    !Array.isArray(given) ||
    given.length < min ||
    given.length > max ||
    given.some((entry) => typeof entry !== "string" || !ok(entry))
  )
    throw fail(`${key} must be ${min} to ${max} ${say}`);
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
    "statsFiles",
    "distDirs",
    "ignoreExtensions",
    "palette",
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
    if (typeof given !== "string" || !COLOR.test(given))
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
  const path = (entry: string) =>
    entry.trim() !== "" && entry.length <= 200 && !CONTROL.test(entry) && !entry.startsWith("/");
  if (input["statsFiles"] !== undefined)
    out["statsFiles"] = list(
      input["statsFiles"],
      "statsFiles",
      [0, 16],
      path,
      "workspace-relative paths",
    );
  if (input["distDirs"] !== undefined)
    out["distDirs"] = list(input["distDirs"], "distDirs", [0, 8], path, "workspace-relative paths");
  if (input["ignoreExtensions"] !== undefined)
    out["ignoreExtensions"] = list(
      input["ignoreExtensions"],
      "ignoreExtensions",
      [0, 16],
      (entry) => /^\.[A-Za-z0-9]{1,12}$/u.test(entry),
      "endings like .map",
    );
  if (input["palette"] !== undefined)
    out["palette"] = list(
      input["palette"],
      "palette",
      [2, 12],
      (entry) => COLOR.test(entry),
      "colours like #4f9cf9",
    );
  return out as unknown as Configuration;
}
