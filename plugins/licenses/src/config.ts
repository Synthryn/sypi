export const ECOSYSTEMS = ["npm", "python", "cargo", "go"] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];
export const ACTIONS = ["warn", "deny", "allow"] as const;
export type Action = (typeof ACTIONS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Licenses that are fine (`MIT`, `Apache-*`); when not empty, a license that is not listed is denied. */
  readonly allow: readonly string[];
  /** Licenses that are never fine; beats `allow`. */
  readonly deny: readonly string[];
  /** Packages that are exempt from the policy: `name`, `name@version` or `@scope/*`. */
  readonly exceptions: readonly string[];
  /** License patterns that count as copyleft. */
  readonly copyleftLicenses: readonly string[];
  readonly copyleftAction: Action;
  /** What a license that is missing or not recognized counts as. */
  readonly unknownAction: Action;
  readonly ecosystems: readonly Ecosystem[];
  readonly excludeFolders: readonly string[];
  readonly maxDepth: number;
  readonly maxPackages: number;
  readonly timeoutSeconds: number;
  /** Seconds a finished scan is reused (0: scan on every call). */
  readonly cacheSeconds: number;
  /** The cargo home and the Go module cache; empty means the usual place (CARGO_HOME, GOMODCACHE). */
  readonly cargoHome: string;
  readonly goModCache: string;
  /** Rows of a tool result. */
  readonly limit: number;
  readonly outputBytes: number;
  readonly panelRows: number;
  readonly licenseRows: number;
  /** Export files, relative to the workspace. */
  readonly noticesFile: string;
  readonly csvFile: string;
  readonly jsonFile: string;
  /** Whether the notices file carries license texts, and how many bytes of each. */
  readonly noticesTexts: boolean;
  readonly noticeTextBytes: number;
  /** Bytes of one approved write, and the writes one export may take. */
  readonly exportPartBytes: number;
  readonly exportParts: number;
  readonly okGlyph: string;
  readonly copyleftGlyph: string;
  readonly unknownGlyph: string;
  readonly deniedGlyph: string;
  /** The message the panel's ask button puts in the composer; {name} {version} {license} {why} are replaced. */
  readonly askTemplate: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  allow: [],
  deny: [],
  exceptions: [],
  copyleftLicenses: [
    "GPL-*",
    "AGPL-*",
    "LGPL-*",
    "MPL-*",
    "EPL-*",
    "CDDL-*",
    "EUPL-*",
    "OSL-*",
    "SSPL-*",
    "CC-BY-SA-*",
  ],
  copyleftAction: "warn",
  unknownAction: "warn",
  ecosystems: [...ECOSYSTEMS],
  excludeFolders: [".git", "dist", "build", "target", ".cache"],
  maxDepth: 5,
  maxPackages: 5000,
  timeoutSeconds: 30,
  cacheSeconds: 60,
  cargoHome: "",
  goModCache: "",
  limit: 50,
  outputBytes: 24000,
  panelRows: 15,
  licenseRows: 10,
  noticesFile: "THIRD_PARTY_NOTICES.md",
  csvFile: "licenses.csv",
  jsonFile: "licenses.json",
  noticesTexts: true,
  noticeTextBytes: 3000,
  exportPartBytes: 20000,
  exportParts: 6,
  okGlyph: "●",
  copyleftGlyph: "▲",
  unknownGlyph: "?",
  deniedGlyph: "✕",
  askTemplate: "Replace {name}@{version} ({license}) or explain how to comply: {why}",
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxDepth: [1, 8],
  maxPackages: [100, 50000],
  timeoutSeconds: [1, 300],
  cacheSeconds: [0, 3600],
  limit: [1, 200],
  outputBytes: [1000, 64000],
  panelRows: [1, 30],
  licenseRows: [1, 20],
  noticeTextBytes: [200, 20000],
  exportPartBytes: [2000, 22000],
  exportParts: [1, 16],
};
const FLAGS = ["enabled", "noticesTexts"] as const;
/** Free text settings and the longest each may be. */
const TEXTS: Readonly<Record<string, number>> = {
  okGlyph: 4,
  copyleftGlyph: 4,
  unknownGlyph: 4,
  deniedGlyph: 4,
  askTemplate: 200,
};
const LISTS: Readonly<Record<string, readonly [number, number]>> = {
  allow: [128, 64],
  deny: [128, 64],
  exceptions: [256, 128],
  copyleftLicenses: [64, 64],
  excludeFolders: [64, 64],
};
const FILES = ["noticesFile", "csvFile", "jsonFile"] as const;

/** Whether text is a single printable line (no control characters). */
export const oneLine = (value: string): boolean =>
  Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 127,
  );

/** A relative path inside the workspace: letters, digits and . _ - / only, no `..`, no leading slash. */
export const safeRelative = (path: string): boolean =>
  path.length > 0 &&
  path.length <= 120 &&
  /^[\w.-]+(\/[\w.-]+)*$/u.test(path) &&
  !path.split("/").some((part) => part === "." || part === "..");

const fail = (why: string) => new Error(`Invalid licenses configuration: ${why}`);

function choice<T extends string>(key: string, given: unknown, options: readonly T[]): T {
  if (typeof given !== "string" || !(options as readonly string[]).includes(given))
    throw fail(`${key} must be one of ${options.join(", ")}`);
  return given as T;
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...Object.keys(LISTS),
    ...FLAGS,
    ...FILES,
    "copyleftAction",
    "unknownAction",
    "ecosystems",
    "cargoHome",
    "goModCache",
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
  for (const [key, max] of Object.entries(TEXTS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > max || !oneLine(given))
      throw fail(`${key} must be one line of up to ${max} characters`);
    out[key] = given;
  }
  for (const [key, [count, size]] of Object.entries(LISTS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      !Array.isArray(given) ||
      given.length > count ||
      given.some(
        (item) => typeof item !== "string" || item === "" || item.length > size || !oneLine(item),
      )
    )
      throw fail(
        `${key} must be a list of up to ${count} one-line texts of up to ${size} characters`,
      );
    out[key] = given;
  }
  for (const key of FILES) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !safeRelative(given))
      throw fail(`${key} must be a path inside the workspace (letters, digits, . _ - /)`);
    out[key] = given;
  }
  for (const key of ["copyleftAction", "unknownAction"] as const)
    if (input[key] !== undefined) out[key] = choice(key, input[key], ACTIONS);
  const ecosystems = input["ecosystems"];
  if (ecosystems !== undefined) {
    if (!Array.isArray(ecosystems) || ecosystems.length > ECOSYSTEMS.length)
      throw fail(`ecosystems must be a list of ${ECOSYSTEMS.join(", ")}`);
    out["ecosystems"] = ecosystems.map((item) => choice("ecosystems", item, ECOSYSTEMS));
  }
  for (const key of ["cargoHome", "goModCache"] as const) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || (given !== "" && !given.startsWith("/")) || !oneLine(given))
      throw fail(`${key} must be an absolute folder or empty`);
    out[key] = given;
  }
  return out as unknown as Configuration;
}
