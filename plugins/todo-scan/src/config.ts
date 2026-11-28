export const GROUPS = ["tag", "file"] as const;
export const SORTS = ["location", "age", "tag"] as const;
export const STATUS_MODES = ["count", "tags", "off"] as const;
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** The words that mark a line, in the order the tag filter lists them. */
  readonly tags: readonly string[];
  /** A regular expression replacing the tag list: group `tag` (or 1) is the tag, `text` (or 2) the text. */
  readonly pattern: string;
  readonly caseSensitive: boolean;
  /** Whether a tag only counts after a comment opener (`//`, `#`, `/*`, `--`, ...). */
  readonly commentsOnly: boolean;
  /** Names (or `*` patterns) of files and folders never scanned, besides what git ignores. */
  readonly ignore: readonly string[];
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  readonly maxItems: number;
  /** Seconds a finished scan is reused; Refresh and a changed setting scan again at once. */
  readonly scanSeconds: number;
  /** Whether git blame gives each marker an age and an author. */
  readonly blame: boolean;
  /** Files blamed at most per scan. */
  readonly blameFiles: number;
  readonly groupBy: (typeof GROUPS)[number];
  readonly sort: (typeof SORTS)[number];
  readonly itemsShown: number;
  readonly textWidth: number;
  readonly showAge: boolean;
  readonly showAuthor: boolean;
  readonly openLabel: string;
  readonly fixLabel: string;
  /** The message the fix button puts in the composer: {tag} {file} {line} {text}. */
  readonly fixPrompt: string;
  readonly tagTones: Readonly<Record<string, Tone>>;
  readonly status: (typeof STATUS_MODES)[number];
  readonly statusLabel: string;
  /** Tags the status counts; empty counts all. */
  readonly statusTags: readonly string[];
  /** The status turns warning / danger at this many markers; 0 never. */
  readonly statusWarnAt: number;
  readonly statusDangerAt: number;
  /** Rows `todos.scan` returns at most. */
  readonly toolRows: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  tags: ["TODO", "FIXME", "HACK", "XXX", "NOTE"],
  pattern: "",
  caseSensitive: true,
  commentsOnly: true,
  ignore: ["node_modules", "dist", "build", "vendor", "*.min.js", "*.lock"],
  maxFiles: 5000,
  maxFileKiB: 256,
  maxItems: 2000,
  scanSeconds: 10,
  blame: true,
  blameFiles: 30,
  groupBy: "tag",
  sort: "location",
  itemsShown: 10,
  textWidth: 90,
  showAge: true,
  showAuthor: true,
  openLabel: "Open",
  fixLabel: "Ask the agent to fix",
  fixPrompt: "Fix the {tag} in {file} at line {line}: {text}",
  tagTones: { TODO: "info", FIXME: "danger", HACK: "warning", XXX: "danger", NOTE: "neutral" },
  status: "count",
  statusLabel: "todos",
  statusTags: [],
  statusWarnAt: 25,
  statusDangerAt: 100,
  toolRows: 50,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxFiles: [100, 50000],
  maxFileKiB: [4, 2048],
  maxItems: [50, 20000],
  scanSeconds: [0, 600],
  blameFiles: [0, 200],
  itemsShown: [3, 25],
  textWidth: [20, 300],
  statusWarnAt: [0, 100000],
  statusDangerAt: [0, 100000],
  toolRows: [5, 100],
};
const FLAGS = [
  "enabled",
  "caseSensitive",
  "commentsOnly",
  "blame",
  "showAge",
  "showAuthor",
] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = {
  groupBy: GROUPS,
  sort: SORTS,
  status: STATUS_MODES,
};
const TEXTS: Readonly<Record<string, number>> = {
  openLabel: 32,
  fixLabel: 32,
  fixPrompt: 200,
  statusLabel: 24,
  pattern: 200,
};
const LISTS = ["tags", "ignore", "statusTags"] as const;

const fail = (why: string) => new Error(`Invalid todo-scan configuration: ${why}`);

function words(value: unknown, key: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 32 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 64)
  )
    throw fail(`${key} must be a list of up to 32 short strings`);
  return value as string[];
}

/** The expression a configuration scans lines with. */
export function matcher(config: Configuration): RegExp {
  const flags = config.caseSensitive ? "u" : "iu";
  if (config.pattern !== "") return new RegExp(config.pattern, flags);
  const tags = config.tags.map((tag) => tag.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|");
  const lead = config.commentsOnly
    ? String.raw`(?:\/\/|#|\/\*|\*|--|;|<!--|%|"""|''')[\s@]*`
    : String.raw`(?:^|[^\w])`;
  return new RegExp(String.raw`${lead}(${tags})\b(?:\([^)]*\))?[\s:.\-]*(.*)$`, flags);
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
    "tagTones",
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
    if (typeof given !== "string" || given.length > max || (key !== "pattern" && given === ""))
      throw fail(`${key} must be text of up to ${max} characters`);
    out[key] = given;
  }
  for (const key of LISTS) if (input[key] !== undefined) out[key] = words(input[key], key);
  const tones = input["tagTones"];
  if (tones !== undefined) {
    if (typeof tones !== "object" || tones === null || Array.isArray(tones))
      throw fail("tagTones must map tags to tones");
    for (const [tag, tone] of Object.entries(tones))
      if (!(TONES as readonly unknown[]).includes(tone))
        throw fail(`tagTones.${tag} must be one of ${TONES.join(", ")}`);
    out["tagTones"] = tones;
  }
  const config = out as unknown as Configuration;
  if (config.tags.length === 0 && config.pattern === "") throw fail("tags must not be empty");
  try {
    matcher(config);
  } catch {
    throw fail("pattern is not a valid regular expression");
  }
  return config;
}
