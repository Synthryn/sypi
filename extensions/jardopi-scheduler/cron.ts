/**
 * jardopi-scheduler/cron — a minimal, dependency-free schedule parser (L7).
 *
 * Three schedule kinds, each a plain string the user writes:
 *
 *   • "cron"     — a 5-field cron expression `min hour dom month dow`, local
 *                  time. Each field supports `*`, a number, a comma list
 *                  (`1,15,30`), a range (`9-17`), and a step over `*` or a range
 *                  (`*​/15`, `0-30/10`). Minute 0-59, hour 0-23, day-of-month
 *                  1-31, month 1-12, day-of-week 0-6 (0 = Sunday; 7 also Sunday).
 *                  When BOTH day-of-month and day-of-week are restricted (neither
 *                  is `*`) a tick matches if EITHER matches (classic cron OR).
 *                  Seconds are not supported — the finest granularity is a minute.
 *   • "interval" — `<n><unit>` with unit s|m|h|d, e.g. "30m", "2h", "45s", "1d".
 *   • "once"     — an ISO-8601 timestamp, e.g. "2026-08-01T09:00:00Z".
 *
 * Everything here is pure: given a schedule and a "from" epoch it returns the
 * next fire time (epoch ms) or null when there is none (a past "once", an
 * interval/cron with no match inside the search horizon). Real scheduling feeds
 * these `Date.now()`; tests feed a fixed clock.
 */

/** The three schedule kinds a user can express. */
export type ScheduleKind = "cron" | "interval" | "once";

/** Thrown when a schedule string is not valid for its kind. */
export class ScheduleParseError extends Error {
  override readonly name = "ScheduleParseError";
}

/** Per-field bounds for the 5-field cron grammar (minute..day-of-week). */
const FIELD_BOUNDS: ReadonlyArray<{ min: number; max: number }> = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
];

/** A parsed cron expression: the allowed value set per field + restriction flags. */
export interface ParsedCron {
  readonly minute: ReadonlySet<number>;
  readonly hour: ReadonlySet<number>;
  readonly dom: ReadonlySet<number>;
  readonly month: ReadonlySet<number>;
  readonly dow: ReadonlySet<number>;
  /** True when the day-of-month field is not a bare `*`. */
  readonly domRestricted: boolean;
  /** True when the day-of-week field is not a bare `*`. */
  readonly dowRestricted: boolean;
}

/** How far ahead a cron search will look before giving up (≈ 366 days of minutes). */
const MAX_CRON_MINUTES = 366 * 24 * 60;

/** Parse one comma/range/step cron field into its allowed value set. */
function parseCronField(spec: string, index: number): Set<number> {
  const bounds = FIELD_BOUNDS[index];
  if (bounds === undefined) throw new ScheduleParseError(`cron: no such field index ${index}`);
  const { min, max } = bounds;
  const isDow = index === 4;
  const out = new Set<number>();
  for (const rawPart of spec.split(",")) {
    const part = rawPart.trim();
    if (part === "") throw new ScheduleParseError(`cron: empty field entry in "${spec}"`);
    const [rangePart, stepPart] = part.split("/", 2) as [string, string | undefined];
    let step = 1;
    if (stepPart !== undefined) {
      step = Number(stepPart);
      if (!Number.isInteger(step) || step <= 0) {
        throw new ScheduleParseError(`cron: bad step "${stepPart}" in "${part}"`);
      }
    }
    let lo: number;
    let hi: number;
    if (rangePart === "*") {
      lo = min;
      hi = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-", 2) as [string, string];
      lo = Number(a);
      hi = Number(b);
    } else {
      lo = Number(rangePart);
      hi = lo;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
      throw new ScheduleParseError(`cron: non-integer in "${part}"`);
    }
    if (lo > hi) throw new ScheduleParseError(`cron: descending range "${part}"`);
    for (let v = lo; v <= hi; v += step) {
      const value = isDow && v === 7 ? 0 : v;
      if (value < min || value > max) {
        throw new ScheduleParseError(`cron: value ${v} out of range ${min}-${max} in "${part}"`);
      }
      out.add(value);
    }
  }
  return out;
}

/** Parse a 5-field cron expression; throws {@link ScheduleParseError} on any fault. */
export function parseCron(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new ScheduleParseError(`cron: expected 5 fields, got ${fields.length} in "${expr}"`);
  }
  const [minF, hourF, domF, monthF, dowF] = fields as [string, string, string, string, string];
  return {
    minute: parseCronField(minF, 0),
    hour: parseCronField(hourF, 1),
    dom: parseCronField(domF, 2),
    month: parseCronField(monthF, 3),
    dow: parseCronField(dowF, 4),
    domRestricted: domF !== "*",
    dowRestricted: dowF !== "*",
  };
}

/** Whether a wall-clock `Date` (local time) satisfies a parsed cron expression. */
export function matchesCron(parsed: ParsedCron, date: Date): boolean {
  if (!parsed.minute.has(date.getMinutes())) return false;
  if (!parsed.hour.has(date.getHours())) return false;
  if (!parsed.month.has(date.getMonth() + 1)) return false;
  const domOk = parsed.dom.has(date.getDate());
  const dowOk = parsed.dow.has(date.getDay());
  if (parsed.domRestricted && parsed.dowRestricted) return domOk || dowOk;
  if (parsed.domRestricted) return domOk;
  if (parsed.dowRestricted) return dowOk;
  return true;
}

/** Next cron fire strictly after `from` (epoch ms), or null within the horizon. */
export function nextCronFire(parsed: ParsedCron, from: number): number | null {
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1); // strictly after from's minute
  for (let i = 0; i < MAX_CRON_MINUTES; i++) {
    if (matchesCron(parsed, d)) return d.getTime();
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

/** Milliseconds per interval unit. */
const UNIT_MS: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parse an interval string (`30m`, `2h`, …) into milliseconds; throws on fault. */
export function parseInterval(expr: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(expr.trim());
  if (match === null) {
    throw new ScheduleParseError(`interval: expected "<n>s|m|h|d", got "${expr}"`);
  }
  const n = Number(match[1]);
  const unit = UNIT_MS[match[2] ?? ""];
  if (unit === undefined || n <= 0) {
    throw new ScheduleParseError(`interval: bad interval "${expr}"`);
  }
  return n * unit;
}

/** Parse an ISO-8601 timestamp for a "once" schedule into epoch ms; throws on fault. */
export function parseOnce(expr: string): number {
  const ms = Date.parse(expr.trim());
  if (Number.isNaN(ms)) throw new ScheduleParseError(`once: not an ISO timestamp: "${expr}"`);
  return ms;
}

/**
 * Validate a schedule string for its kind, throwing {@link ScheduleParseError}
 * when malformed. Used by the `add` op so a bad schedule is rejected up front.
 */
export function validateSchedule(kind: ScheduleKind, expr: string): void {
  switch (kind) {
    case "cron":
      parseCron(expr);
      return;
    case "interval":
      parseInterval(expr);
      return;
    case "once":
      parseOnce(expr);
      return;
    default: {
      const never: never = kind;
      throw new ScheduleParseError(`unknown schedule kind: ${String(never)}`);
    }
  }
}

/**
 * The next fire time (epoch ms) strictly after `from` for a schedule, or null
 * when there is none — a "once" already in the past, or a cron with no match in
 * the search horizon. Throws {@link ScheduleParseError} on a malformed string.
 */
export function nextFire(kind: ScheduleKind, expr: string, from: number): number | null {
  switch (kind) {
    case "cron":
      return nextCronFire(parseCron(expr), from);
    case "interval":
      return from + parseInterval(expr);
    case "once": {
      const at = parseOnce(expr);
      return at > from ? at : null;
    }
    default: {
      const never: never = kind;
      throw new ScheduleParseError(`unknown schedule kind: ${String(never)}`);
    }
  }
}
