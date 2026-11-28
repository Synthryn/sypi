export const RANK = { debug: 1, info: 2, warn: 3, error: 4, fatal: 5 } as const;
export type Level = keyof typeof RANK;
export const rankOf = (level: Level | "any" | ""): number =>
  level === "" || level === "any" ? 0 : RANK[level];

/** One log line understood: when it happened, how bad, and what it said. */
export interface Entry {
  readonly level: Level | "";
  /** Epoch milliseconds, when the line carries a time. */
  readonly at: number | undefined;
  /** The time as the line wrote it. */
  readonly time: string;
  readonly message: string;
}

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
const lower = (word: string): Level | undefined => WORDS[word.toUpperCase()];
/** macOS `log show --style compact` marks the line's type with one or two letters after the time. */
const MACOS: Readonly<Record<string, Level>> = {
  E: "error",
  F: "fatal",
  Df: "info",
  I: "info",
  Db: "debug",
};

const TIME = [
  /\b(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,](\d{1,9}))?(?:\s?(Z|[+-]\d{2}:?\d{2}))?/u,
  /\b(\d{4})\/(\d{2})\/(\d{2}) (\d{2}:\d{2}:\d{2})/u,
  /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) {1,2}(\d{1,2}) (\d{2}:\d{2}:\d{2})/u,
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The first time in a line: its text, where it ends, and the moment it names. */
function timeOf(
  line: string,
  now: number,
): { text: string; end: number; at: number | undefined } | undefined {
  const head = line.slice(0, 120);
  const iso = TIME[0]?.exec(head);
  if (iso) {
    const [text, date = "", clock = "", fraction = "", zone = ""] = iso;
    const offset = /^[+-]\d{4}$/u.test(zone) ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
    const at = Date.parse(`${date}T${clock}.${fraction.padEnd(3, "0").slice(0, 3)}${offset}`);
    return { text, end: iso.index + text.length, at: Number.isNaN(at) ? undefined : at };
  }
  const slash = TIME[1]?.exec(head);
  if (slash) {
    const at = Date.parse(`${slash[1]}-${slash[2]}-${slash[3]}T${slash[4]}`);
    return {
      text: slash[0],
      end: slash.index + slash[0].length,
      at: Number.isNaN(at) ? undefined : at,
    };
  }
  const syslog = TIME[2]?.exec(head);
  if (syslog) {
    const month = MONTHS.indexOf(syslog[1] ?? "") + 1;
    const year = new Date(now).getFullYear();
    let at = Date.parse(
      `${year}-${String(month).padStart(2, "0")}-${(syslog[2] ?? "1").padStart(2, "0")}T${syslog[3]}`,
    );
    if (at > now + 86_400_000)
      at = Date.parse(
        `${year - 1}-${String(month).padStart(2, "0")}-${(syslog[2] ?? "1").padStart(2, "0")}T${syslog[3]}`,
      );
    return {
      text: syslog[0],
      end: syslog.index + syslog[0].length,
      at: Number.isNaN(at) ? undefined : at,
    };
  }
  return undefined;
}

const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

/** A JSON log line: the usual field names for time, level and message. */
function jsonEntry(line: string, now: number): Entry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  const pick = (...names: string[]) =>
    names.map((name) => fields[name]).find((given) => given !== undefined);
  const stamp = pick("time", "timestamp", "ts", "@timestamp", "t");
  const label = text(pick("level", "severity", "lvl", "levelname", "log.level"));
  const numeric = typeof pick("level") === "number" ? Number(pick("level")) : undefined;
  const level =
    lower(label) ??
    (numeric === undefined
      ? undefined
      : numeric >= 60
        ? "fatal"
        : numeric >= 50
          ? "error"
          : numeric >= 40
            ? "warn"
            : numeric >= 30
              ? "info"
              : "debug");
  const said = text(pick("msg", "message", "error", "err", "event"));
  const moment =
    typeof stamp === "number"
      ? stamp < 1e11
        ? stamp * 1000
        : stamp
      : stamp === undefined
        ? undefined
        : Date.parse(text(stamp));
  const parsed = timeOf(text(stamp), now);
  const at = moment === undefined || Number.isNaN(moment) ? parsed?.at : moment;
  return {
    level: level ?? "",
    at,
    time: typeof stamp === "number" && at !== undefined ? new Date(at).toISOString() : text(stamp),
    message: said === "" ? line : said,
  };
}

const LEVEL_WORD =
  /\b(FATAL|CRITICAL|CRIT|PANIC|EMERG|ALERT|SEVERE|ERROR|ERR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE|VERBOSE)\b/u;
const LEVEL_KEY = /\b(?:level|lvl|severity)="?([A-Za-z]+)"?/iu;
const BRACKETED =
  /[[(<](fatal|critical|crit|panic|error|err|warning|warn|notice|info|debug|trace)[\])>]/iu;
const PROSE = /\b(error|exception|fatal|panic|warning|warn)\b/iu;

/** What a line says about itself. `style` names the program that printed it, for formats only it uses. */
export function parseLine(raw: string, now: number, style: "plain" | "macos" = "plain"): Entry {
  const line = raw.trimEnd();
  if (line.startsWith("{")) {
    const json = jsonEntry(line, now);
    if (json) return json;
  }
  const when = timeOf(line, now);
  const rest = when ? `${line.slice(0, when.end - when.text.length)}${line.slice(when.end)}` : line;
  const afterTime = when ? line.slice(when.end) : line;
  let level: Level | "" = "";
  let message = rest.trim();
  const macos = style === "macos" ? /^\s*(Df|Db|E|F|I)\s+/u.exec(afterTime) : null;
  const keyed = LEVEL_KEY.exec(line);
  const head = line.slice(0, (when?.end ?? 0) + 80);
  const word = LEVEL_WORD.exec(head) ?? BRACKETED.exec(head);
  if (macos) {
    level = MACOS[macos[1] ?? ""] ?? "";
    message = afterTime.slice(macos[0].length).trim();
  } else if (keyed && lower(keyed[1] ?? "")) level = lower(keyed[1] ?? "") ?? "";
  else if (word) {
    level = lower(word[1] ?? "") ?? "";
    message = message
      .replace(word[0], "")
      .replace(/^[\s[\]():<>|-]+/u, "")
      .replaceAll(/\s+/gu, " ")
      .trim();
  } else {
    const prose = PROSE.exec(line);
    if (prose) {
      const found = (prose[1] ?? "").toLowerCase();
      level =
        found === "fatal" || found === "panic"
          ? "fatal"
          : found === "warning" || found === "warn"
            ? "warn"
            : "error";
    }
  }
  return {
    level,
    at: when?.at,
    time: when?.text ?? "",
    message: message === "" ? line.trim() : message,
  };
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const HEX = /\b(?:0x[0-9a-f]+|[0-9a-f]{8,})\b/giu;
const ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/gu;
const QUOTED = /"[^"]{0,200}"|'[^']{0,200}'/gu;
const NUMBER = /\d+/gu;

/** The message with what varies between repeats (ids, numbers, addresses, quoted values) blanked out. */
export const fingerprint = (message: string): string =>
  message
    .replaceAll(UUID, "<id>")
    .replaceAll(ADDRESS, "<ip>")
    .replaceAll(HEX, "<hex>")
    .replaceAll(QUOTED, "<str>")
    .replaceAll(NUMBER, "<n>")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase()
    .slice(0, 200);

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
    /((?:["']?)\b[\w.-]*(?:api[_-]?key|secret|token|password|passwd|authorization|credential)[\w.-]*(?:["']?)\s*[:=]\s*["']?)[^\s"',;&}]+/giu,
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
