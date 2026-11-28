export const LEVELS = ["fatal", "error", "warn", "info", "debug"] as const;
export type Level = (typeof LEVELS)[number];
/** A line's level, or `other` for a line that does not say. */
export type Tag = Level | "other";
export const TAGS: readonly Tag[] = [...LEVELS, "other"];

/** A filter the panel offers as a button. */
export interface Preset {
  readonly name: string;
  readonly pattern: string;
  readonly regex: boolean;
}

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Tails running at once. */
  readonly maxFollowing: number;
  /** Lines a tail starts from (the end of each file). */
  readonly initialLines: number;
  /** Lines a tail keeps for the panel and the model. */
  readonly bufferLines: number;
  /** Characters kept of one line. */
  readonly maxLineChars: number;
  readonly panelRows: number;
  /** Lines shown before and after the chosen line in the panel. */
  readonly contextLines: number;
  /** Lines before and after the chosen line that the ask button puts in the message. */
  readonly askContext: number;
  /** The message the ask button puts in the composer; {level} {source} {n} {message} {context} are replaced. */
  readonly askTemplate: string;
  readonly askBytes: number;
  /** Whether `/tail` may run a command and follow its output. */
  readonly allowCommands: boolean;
  /** Milliseconds between looks at a file that is missing or cannot be watched. */
  readonly pollMs: number;
  /** Seconds a followed command may run. */
  readonly commandSeconds: number;
  /** Whether tails are listed in the host's Jobs tray. */
  readonly hostJobs: boolean;
  /** Whether secrets in lines (tokens, passwords, keys) are hidden. */
  readonly redact: boolean;
  readonly redactPatterns: readonly string[];
  /** Whether a JSON line is shown as time, level, message and key=value pairs. */
  readonly prettyJson: boolean;
  /** The levels the panel shows when it opens. */
  readonly levels: readonly Tag[];
  readonly filters: readonly Preset[];
  /** Bookmarks kept per tail. */
  readonly bookmarkLimit: number;
  /** File names (with `*`) and folder names the model may read with tail.read. */
  readonly readNames: readonly string[];
  readonly readFolders: readonly string[];
  /** Lines tail.read returns when the call does not say. */
  readonly readLines: number;
  /** Bytes read from the end of a file by one tail.read. */
  readonly readBytes: number;
  readonly outputBytes: number;
  readonly fatalGlyph: string;
  readonly errorGlyph: string;
  readonly warnGlyph: string;
  readonly infoGlyph: string;
  readonly debugGlyph: string;
  readonly otherGlyph: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  maxFollowing: 4,
  initialLines: 50,
  bufferLines: 2000,
  maxLineChars: 400,
  panelRows: 15,
  contextLines: 3,
  askContext: 5,
  askTemplate:
    "Investigate this {level} from {source} (line {n}): {message}\n\nThe lines around it:\n{context}",
  askBytes: 6000,
  allowCommands: true,
  pollMs: 500,
  commandSeconds: 1800,
  hostJobs: true,
  redact: true,
  redactPatterns: [],
  prettyJson: true,
  levels: [...TAGS],
  filters: [
    { name: "errors", pattern: "error|exception|fatal|panic|traceback", regex: true },
    { name: "timeouts", pattern: "timeout|timed out", regex: true },
  ],
  bookmarkLimit: 20,
  readNames: ["*.log", "*.log.*", "*.out", "*.err", "*.txt", "*.jsonl", "*.ndjson"],
  readFolders: ["log", "logs"],
  readLines: 100,
  readBytes: 2_000_000,
  outputBytes: 24000,
  fatalGlyph: "◆",
  errorGlyph: "●",
  warnGlyph: "▲",
  infoGlyph: "○",
  debugGlyph: "·",
  otherGlyph: " ",
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxFollowing: [1, 8],
  initialLines: [0, 1000],
  bufferLines: [100, 20000],
  maxLineChars: [40, 2000],
  panelRows: [1, 30],
  contextLines: [0, 10],
  askContext: [0, 20],
  askBytes: [256, 30000],
  pollMs: [100, 10000],
  commandSeconds: [10, 86400],
  bookmarkLimit: [1, 100],
  readLines: [1, 500],
  readBytes: [10_000, 50_000_000],
  outputBytes: [1000, 64000],
};
const FLAGS = ["enabled", "allowCommands", "hostJobs", "redact", "prettyJson"] as const;
/** Free text settings and the longest each may be. */
const TEXTS: Readonly<Record<string, number>> = {
  askTemplate: 600,
  fatalGlyph: 4,
  errorGlyph: 4,
  warnGlyph: 4,
  infoGlyph: 4,
  debugGlyph: 4,
  otherGlyph: 4,
};

/** Whether text is a single printable line (no control characters). */
export const oneLine = (value: string): boolean =>
  Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 127,
  );

const fail = (why: string) => new Error(`Invalid log-tail configuration: ${why}`);

const words = (given: unknown, key: string, count: number, size: number): string[] => {
  if (
    !Array.isArray(given) ||
    given.length > count ||
    given.some((item) => typeof item !== "string" || item.length > size || !oneLine(item))
  )
    throw fail(
      `${key} must be a list of up to ${count} one-line texts of up to ${size} characters`,
    );
  return given as string[];
};

function presets(given: unknown): Preset[] {
  if (!Array.isArray(given) || given.length > 8) throw fail("filters must be a list of up to 8");
  return given.map((item: unknown) => {
    const entry = (typeof item === "object" && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    if (Object.keys(entry).some((key) => !["name", "pattern", "regex"].includes(key)))
      throw fail("a filter holds name, pattern and regex only");
    const { name, pattern, regex } = entry;
    if (typeof name !== "string" || name === "" || name.length > 24 || !oneLine(name))
      throw fail("a filter name is one line of 1-24 characters");
    if (typeof pattern !== "string" || pattern === "" || pattern.length > 200 || !oneLine(pattern))
      throw fail(`filter ${name} needs a one-line pattern of up to 200 characters`);
    if (regex !== undefined && typeof regex !== "boolean")
      throw fail(`filter ${name}: regex must be true or false`);
    if (regex === true)
      try {
        RegExp(pattern, "iu");
      } catch {
        throw fail(`filter ${name} is not a valid regular expression`);
      }
    return { name, pattern, regex: regex === true };
  });
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    "levels",
    "filters",
    "redactPatterns",
    "readNames",
    "readFolders",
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
    // The ask template spans lines; the glyphs are one line.
    const multi = key === "askTemplate";
    if (typeof given !== "string" || given.length > max || (!multi && !oneLine(given)))
      throw fail(`${key} must be text of up to ${max} characters${multi ? "" : " on one line"}`);
    out[key] = given;
  }
  const levels = input["levels"];
  if (levels !== undefined) {
    if (
      !Array.isArray(levels) ||
      levels.some((item) => !(TAGS as readonly unknown[]).includes(item))
    )
      throw fail(`levels must be a list of ${TAGS.join(", ")}`);
    out["levels"] = levels;
  }
  if (input["filters"] !== undefined) out["filters"] = presets(input["filters"]);
  if (input["readNames"] !== undefined)
    out["readNames"] = words(input["readNames"], "readNames", 32, 64);
  if (input["readFolders"] !== undefined)
    out["readFolders"] = words(input["readFolders"], "readFolders", 32, 64);
  if (input["redactPatterns"] !== undefined) {
    const patterns = words(input["redactPatterns"], "redactPatterns", 16, 200);
    for (const pattern of patterns)
      try {
        RegExp(pattern, "u");
      } catch {
        throw fail(`redactPatterns holds an invalid regular expression: ${pattern}`);
      }
    out["redactPatterns"] = patterns;
  }
  return out as unknown as Configuration;
}
