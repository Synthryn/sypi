import type { Level } from "./config.ts";
import { Refusal } from "./result.ts";

const WORDS: Readonly<Record<string, Level>> = {
  FATAL: "fatal",
  CRITICAL: "fatal",
  CRIT: "fatal",
  PANIC: "fatal",
  EMERG: "fatal",
  ALERT: "fatal",
  SEVERE: "error",
  ERROR: "error",
  ERR: "error",
  WARN: "warn",
  WARNING: "warn",
  NOTICE: "info",
  INFO: "info",
  DEBUG: "debug",
  TRACE: "debug",
  VERBOSE: "debug",
};
const levelOf = (word: string): Level | undefined => WORDS[word.toUpperCase()];

/** Bare capitals (INFO) or a bracketed word ([warn]) near the start of a line. */
const HEAD_WORD =
  /(?<![\w-])(FATAL|CRITICAL|CRIT|PANIC|EMERG|ALERT|SEVERE|ERROR|ERR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE|VERBOSE)(?![\w-])|[[(<](fatal|critical|crit|panic|error|err|warning|warn|notice|info|debug|trace)[\])>]/u;
const KEYED = /\b(?:level|lvl|severity)=["']?([A-Za-z]+)/iu;
const FAILURE = /^\s*(?:[\w.$]*(?:Error|Exception)\b|Traceback|panic:|fatal:|error:)/u;
const WARNING = /^\s*warning:/iu;
/** A stack frame or wrapped line: it belongs to the line before it. */
const CONTINUATION = /^(?:\s+\S|Caused by:|\.\.\.)/u;

export const continues = (raw: string): boolean => CONTINUATION.test(raw);

const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

const NUMERIC: readonly [number, Level][] = [
  [60, "fatal"],
  [50, "error"],
  [40, "warn"],
  [30, "info"],
  [0, "debug"],
];
const TIME_KEYS = ["time", "timestamp", "ts", "@timestamp", "t"];
const LEVEL_KEYS = ["level", "severity", "lvl", "levelname", "log.level"];
const MESSAGE_KEYS = ["msg", "message", "event"];

const pick = (fields: Record<string, unknown>, names: readonly string[]) =>
  names.find((name) => fields[name] !== undefined);

const value = (given: unknown): string => {
  const raw = typeof given === "string" ? given : JSON.stringify(given);
  return /[\s"=]/u.test(raw) && typeof given === "string" ? JSON.stringify(given) : raw;
};

/** A JSON log line as time, level, message and the other fields as key=value. */
function fromJson(line: string): Parsed | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const fields = parsed as Record<string, unknown>;
  const timeKey = pick(fields, TIME_KEYS);
  const levelKey = pick(fields, LEVEL_KEYS);
  const messageKey = pick(fields, MESSAGE_KEYS);
  const given = levelKey === undefined ? undefined : fields[levelKey];
  const level =
    typeof given === "number" ? NUMERIC.find(([from]) => given >= from)?.[1] : levelOf(text(given));
  const stamp = timeKey === undefined ? undefined : fields[timeKey];
  const time =
    typeof stamp === "number"
      ? new Date(stamp < 1e11 ? stamp * 1000 : stamp).toISOString()
      : text(stamp);
  const rest = Object.entries(fields)
    .filter(([key]) => key !== timeKey && key !== levelKey && key !== messageKey)
    .map(([key, item]) => `${key}=${value(item)}`);
  const head = [
    time,
    level === undefined ? "" : level.toUpperCase(),
    messageKey ? text(fields[messageKey]) : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { level: level ?? "", text: [head, rest.join(" ")].filter(Boolean).join("  ") };
}

export interface Parsed {
  readonly level: Level | "";
  /** What the panel shows for the line. */
  readonly text: string;
}

/** What a line says about itself: its level, and the text to show (a JSON line pretty-printed). */
export function parseLine(raw: string, pretty: boolean): Parsed {
  const line = raw.trimEnd();
  if (pretty && line.startsWith("{")) {
    const json = fromJson(line);
    if (json) return json;
  }
  const keyed = KEYED.exec(line);
  const word = HEAD_WORD.exec(line.slice(0, 120));
  const level =
    (keyed && levelOf(keyed[1] ?? "")) ||
    (word && levelOf(word[1] ?? word[2] ?? "")) ||
    (WARNING.test(line) ? "warn" : FAILURE.test(line) ? "error" : "");
  return { level, text: line };
}

const SECRETS: readonly [RegExp, string][] = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
    "[redacted]",
  ],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/gu, "[redacted]"],
  [/\b(?:ghp|gho|ghs|ghu|github_pat|glpat|xox[abpr])[-_A-Za-z0-9]{16,}/gu, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/gu, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu, "[redacted]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/giu, "$1 [redacted]"],
  [/(:\/\/[^\s/:@]+:)[^\s/@]+@/gu, "$1[redacted]@"],
  [
    /(["']?\b[\w.-]*(?:api[_-]?key|secret|token|password|passwd|authorization|credential)[\w.-]*["']?\s*[:=]\s*["']?)[^\s"',;&}]+/giu,
    "$1[redacted]",
  ],
];

/** Hides secrets in a line: the built-in shapes plus the settings' own patterns. */
export function redactor(extra: readonly string[]): (line: string) => string {
  const own = extra.map((pattern) => new RegExp(pattern, "gu"));
  return (line) => {
    let out = line;
    for (const [pattern, to] of SECRETS) out = out.replace(pattern, to);
    for (const pattern of own) out = out.replace(pattern, "[redacted]");
    return out;
  };
}

/** A text (any case) or a regular expression the panel narrows the lines by. */
export interface Filter {
  readonly text: string;
  readonly regex: boolean;
}
export const NO_FILTER: Filter = { text: "", regex: false };

export function matcher(filter: Filter): (line: string) => boolean {
  if (filter.text === "") return () => true;
  if (!filter.regex) {
    const needle = filter.text.toLowerCase();
    return (line) => line.toLowerCase().includes(needle);
  }
  try {
    const pattern = new RegExp(filter.text, "iu");
    return (line) => pattern.test(line);
  } catch {
    throw new Refusal(`"${filter.text}" is not a valid regular expression`);
  }
}

/** A glob with `*` for a file name, as a regular expression. */
export const globOf = (glob: string): RegExp =>
  new RegExp(`^${glob.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*")}$`, "u");
