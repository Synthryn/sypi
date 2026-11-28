/** Package settings (profile editor, Plugins, Release notes package settings); every field is optional. */
export const KINDS = [
  "feat",
  "fix",
  "perf",
  "docs",
  "refactor",
  "test",
  "build",
  "ci",
  "chore",
  "style",
  "revert",
  "other",
] as const;
export type Kind = (typeof KINDS)[number];

export interface Configuration {
  /** Commit types listed in the notes (breaking changes are always listed); `other` = not conventional. */
  readonly include: readonly Kind[];
  /** Whether an entry starts with its scope, as `**scope:**`. */
  readonly showScopes: boolean;
  /** Whether an entry ends with the commit's short hash. */
  readonly showHashes: boolean;
  /** Whether an entry ends with the commit's author. */
  readonly showAuthors: boolean;
  /** Whether the heading carries the date. */
  readonly showDate: boolean;
  /** Repository address; when set, `#12` references link to it. Empty = plain references. */
  readonly repoUrl: string;
  /** Regular expression a tag must match to count as a release (it must also hold a x.y.z version). */
  readonly tagPattern: string;
  /** Where the changelog lives, relative to the workspace. */
  readonly changelogPath: string;
  /** Most commits read between the two refs (the newest are kept). */
  readonly maxCommits: number;
  /** `version`: an untagged range is headed with the suggested next version; `unreleased`: always "Unreleased". */
  readonly heading: "version" | "unreleased";
  /** Before 1.0.0 a breaking change bumps this part. */
  readonly preOneBreaking: "minor" | "major";
  /** Whether the writer role polishes the wording (the offline grouping is always available). */
  readonly polish: boolean;
  /** Whether the writer role also adds a short highlights paragraph. */
  readonly highlights: boolean;
  /** The child role (bound to the profile model) that polishes. */
  readonly role: string;
  /** Unchanged lines shown around the changelog edit in the preview. */
  readonly contextLines: number;
}

export const DEFAULTS: Configuration = {
  include: ["feat", "fix", "perf", "docs"],
  showScopes: true,
  showHashes: false,
  showAuthors: false,
  showDate: true,
  repoUrl: "",
  tagPattern: "^v?\\d+\\.\\d+\\.\\d+",
  changelogPath: "CHANGELOG.md",
  maxCommits: 500,
  heading: "version",
  preOneBreaking: "minor",
  polish: true,
  highlights: true,
  role: "notes-writer",
  contextLines: 3,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxCommits: [1, 2000],
  contextLines: [0, 20],
};
const FLAGS = [
  "showScopes",
  "showHashes",
  "showAuthors",
  "showDate",
  "polish",
  "highlights",
] as const;

const fail = (why: string) => new Error(`Invalid release-notes configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...FLAGS,
    "include",
    "repoUrl",
    "tagPattern",
    "changelogPath",
    "heading",
    "preOneBreaking",
    "role",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const numbers: Record<string, number> = {};
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key] ?? (DEFAULTS as unknown as Record<string, number>)[key];
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    numbers[key] = given;
  }
  const flags: Record<string, boolean> = {};
  for (const key of FLAGS) {
    const given = input[key] ?? DEFAULTS[key];
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    flags[key] = given;
  }
  const include = input["include"] ?? DEFAULTS.include;
  if (
    !Array.isArray(include) ||
    new Set(include).size !== include.length ||
    include.some((item) => !KINDS.includes(item as Kind))
  )
    throw fail(`include must be a list of distinct names from ${KINDS.join(", ")}`);
  const repoUrl = input["repoUrl"] ?? DEFAULTS.repoUrl;
  if (
    typeof repoUrl !== "string" ||
    (repoUrl !== "" && !/^https?:\/\/[^\s]{1,256}$/u.test(repoUrl))
  )
    throw fail("repoUrl must be empty or an http(s) address");
  const tagPattern = input["tagPattern"] ?? DEFAULTS.tagPattern;
  if (typeof tagPattern !== "string" || tagPattern.length > 128)
    throw fail("tagPattern must be a regular expression of at most 128 characters");
  try {
    RegExp(tagPattern, "u");
  } catch {
    throw fail("tagPattern is not a valid regular expression");
  }
  const changelogPath = input["changelogPath"] ?? DEFAULTS.changelogPath;
  if (
    typeof changelogPath !== "string" ||
    changelogPath.length > 256 ||
    changelogPath.includes("\0") ||
    changelogPath.startsWith("/") ||
    changelogPath.split(/[\\/]/u).includes("..")
  )
    throw fail("changelogPath must be a path inside the workspace");
  const heading = input["heading"] ?? DEFAULTS.heading;
  if (heading !== "version" && heading !== "unreleased")
    throw fail("heading must be version or unreleased");
  const preOneBreaking = input["preOneBreaking"] ?? DEFAULTS.preOneBreaking;
  if (preOneBreaking !== "minor" && preOneBreaking !== "major")
    throw fail("preOneBreaking must be minor or major");
  const role = input["role"] ?? DEFAULTS.role;
  if (typeof role !== "string" || !/^[\w.-]{1,64}$/u.test(role))
    throw fail("role must be a child role id");
  return {
    ...(numbers as unknown as Configuration),
    ...(flags as unknown as Configuration),
    include: include as Kind[],
    repoUrl: repoUrl.replace(/\/+$/u, ""),
    tagPattern,
    changelogPath,
    heading,
    preOneBreaking,
    role,
  };
}
