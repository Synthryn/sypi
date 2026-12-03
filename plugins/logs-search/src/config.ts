export const KINDS = ["file", "macos", "journal", "docker", "podman"] as const;
type SourceKind = (typeof KINDS)[number];
export const LEVELS = ["any", "debug", "info", "warn", "error", "fatal"] as const;
export type LevelChoice = (typeof LEVELS)[number];

/** One place to look for errors; the model and the panel name it. */
export interface Source {
  readonly name: string;
  readonly kind: SourceKind;
  /** file: a path or glob (relative to the workspace, or absolute); macos: a `log show` predicate; journal: a unit; docker/podman: a container. */
  readonly target: string;
}

/** Package settings (Settings > Plugins tab > Package settings > Logs search settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  readonly sources: readonly Source[];
  /** Folders searched for docker, podman, journalctl, log and tail before the usual ones. */
  readonly path: readonly string[];
  /** Folder names a workspace glob never enters. */
  readonly excludeFolders: readonly string[];
  /** The lowest level a call without a query shows; a call with a query looks at every level. */
  readonly level: LevelChoice;
  /** How far back command line sources look when a call does not say, such as 1h. */
  readonly since: string;
  /** Rows (groups or matches) a result holds. */
  readonly limit: number;
  /** Whether repeated errors are folded into one row with a count. */
  readonly groupRepeats: boolean;
  /** Lines shown before and after a match. */
  readonly contextLines: number;
  /** Files read from one glob, newest first. */
  readonly maxFiles: number;
  /** Bytes read from the end of the logs of one call. */
  readonly maxBytes: number;
  /** Bytes of text in a result. */
  readonly outputBytes: number;
  readonly timeoutSeconds: number;
  /** Whether secrets in log lines (tokens, passwords, keys) are hidden. */
  readonly redact: boolean;
  /** More patterns (regular expressions) to hide. */
  readonly redactPatterns: readonly string[];
  /** Whether tails are listed in the host's Jobs tray. */
  readonly hostJobs: boolean;
  readonly followSeconds: number;
  readonly followPreviewSeconds: number;
  readonly maxFollowing: number;
  /** Lines a tail starts from. */
  readonly tailLines: number;
  readonly panelRows: number;
  /** The message the panel's ask button puts in the composer; {level} {message} {count} {source} {last} are replaced. */
  readonly askTemplate: string;
  readonly fatalGlyph: string;
  readonly errorGlyph: string;
  readonly warnGlyph: string;
  readonly infoGlyph: string;
  readonly debugGlyph: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  sources: [{ name: "workspace", kind: "file", target: "**/*.log" }],
  path: [],
  excludeFolders: ["node_modules", ".git", "dist", "build", "target", "vendor"],
  level: "warn",
  since: "1h",
  limit: 30,
  groupRepeats: true,
  contextLines: 2,
  maxFiles: 20,
  maxBytes: 2_000_000,
  outputBytes: 24000,
  timeoutSeconds: 30,
  redact: true,
  redactPatterns: [],
  hostJobs: true,
  followSeconds: 600,
  followPreviewSeconds: 2,
  maxFollowing: 3,
  tailLines: 20,
  panelRows: 15,
  askTemplate: "Investigate this {level} from {source} (seen {count}x, last {last}): {message}",
  fatalGlyph: "◆",
  errorGlyph: "●",
  warnGlyph: "▲",
  infoGlyph: "○",
  debugGlyph: "·",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  limit: [1, 200],
  contextLines: [0, 10],
  maxFiles: [1, 200],
  maxBytes: [10_000, 50_000_000],
  outputBytes: [1000, 64000],
  timeoutSeconds: [1, 600],
  followSeconds: [10, 3600],
  followPreviewSeconds: [0, 30],
  maxFollowing: [1, 16],
  tailLines: [0, 1000],
  panelRows: [1, 60],
};
const FLAGS = ["enabled", "groupRepeats", "redact", "hostJobs"] as const;
/** Free text settings and the longest each may be. */
const TEXTS = {
  since: 12,
  askTemplate: 200,
  fatalGlyph: 4,
  errorGlyph: 4,
  warnGlyph: 4,
  infoGlyph: 4,
  debugGlyph: 4,
} as const satisfies Partial<Record<keyof Configuration, number>>;

/** Whether text is a single printable line (no control characters). */
export const isSingleLine = (value: string): boolean =>
  Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 127,
  );

const fail = (why: string) => new Error(`Invalid logs-search configuration: ${why}`);

const words = (given: unknown, key: string, count: number, size: number): string[] => {
  if (
    !Array.isArray(given) ||
    given.length > count ||
    given.some((item) => typeof item !== "string" || item.length > size || !isSingleLine(item))
  )
    throw fail(
      `${key} must be a list of up to ${count} one-line texts of up to ${size} characters`,
    );
  return given as string[];
};

function sourcesOf(given: unknown): Source[] {
  if (!Array.isArray(given) || given.length > 32) throw fail("sources must be a list of up to 32");
  const seen = new Set<string>();
  return given.map((item: unknown) => {
    const entry = (typeof item === "object" && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    const { name, kind, target } = entry;
    if (Object.keys(entry).some((key) => !["name", "kind", "target"].includes(key)))
      throw fail("a source holds name, kind and target only");
    if (typeof name !== "string" || !/^[\w.-]{1,32}$/u.test(name))
      throw fail("a source name is 1-32 letters, digits, . _ -");
    if (name === "all") throw fail('"all" is not a source name');
    if (seen.has(name)) throw fail(`two sources are named ${name}`);
    seen.add(name);
    if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind))
      throw fail(`a source kind is one of ${KINDS.join(", ")}`);
    if (typeof target !== "string" || target === "" || target.length > 300 || !isSingleLine(target))
      throw fail(`source ${name} needs a one-line target of up to 300 characters`);
    if (kind !== "macos" && target.startsWith("-"))
      throw fail(`source ${name}: the target must not start with -`);
    if (kind !== "file" && kind !== "macos" && !/^[\w@.:/-]+$/u.test(target))
      throw fail(`source ${name}: ${kind} targets hold letters, digits and . _ @ : / -`);
    return { name, kind: kind as SourceKind, target };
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
    "level",
    "sources",
    "path",
    "excludeFolders",
    "redactPatterns",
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
  if (!/^\d+[smhdw]$/u.test(out.since))
    throw fail("since is a number and s, m, h, d or w, such as 30m");
  const level = input["level"];
  if (level !== undefined) {
    const chosen = LEVELS.find((name) => name === level);
    if (chosen === undefined) throw fail(`level must be one of ${LEVELS.join(", ")}`);
    out["level"] = chosen;
  }
  if (input["sources"] !== undefined) out["sources"] = sourcesOf(input["sources"]);
  const path = input["path"];
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 32 ||
      path.some((item) => typeof item !== "string" || !item.startsWith("/"))
    )
      throw fail("path must be a list of up to 32 absolute folders");
    out["path"] = path;
  }
  if (input["excludeFolders"] !== undefined)
    out["excludeFolders"] = words(input["excludeFolders"], "excludeFolders", 64, 64);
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
  return out;
}
