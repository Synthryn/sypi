/**
 * sypi-scheduler/cron: the package-owned, dependency-free schedule parser.
 *
 * Three kinds: "cron" (5-field `min hour dom month dow`, supporting `*`,
 * lists, ranges, and steps; when both dom and dow are restricted, a tick
 * matches on EITHER, classic cron OR), "interval" (`<n><unit>` with s|m|h|d),
 * and "once" (an ISO-8601 timestamp). Pure: given a schedule and a "from"
 * epoch, returns the next fire time or null when there is none.
 */

export type ScheduleKind = "cron" | "interval" | "once";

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

const UNIT_MS: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};
const MAX_INTERVAL_MS = 366 * 24 * 60 * 60 * 1_000;

export function parseInterval(expr: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(expr.trim());
  if (match === null) {
    throw new ScheduleParseError(`interval: expected "<n>s|m|h|d", got "${expr}"`);
  }
  const n = Number(match[1]);
  const unit = UNIT_MS[match[2] ?? ""];
  const duration = unit === undefined ? undefined : n * unit;
  if (
    unit === undefined ||
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    duration === undefined ||
    !Number.isSafeInteger(duration) ||
    duration > MAX_INTERVAL_MS
  ) {
    throw new ScheduleParseError(`interval: bad interval "${expr}"`);
  }
  return duration;
}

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
