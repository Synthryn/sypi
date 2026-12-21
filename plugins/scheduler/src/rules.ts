/** A refusal with words the person can act on. */
export class ScheduleError extends Error {}

/** When a schedule fires: once at a time, every so often, or by a five-field cron expression. */
export type Rule =
  | { readonly kind: "once"; readonly at: number }
  | { readonly kind: "every"; readonly ms: number }
  | { readonly kind: "cron"; readonly expr: string }
  | { readonly kind: "reset"; readonly at: number };

export const FORMS =
  "in 20m · at 9am · tomorrow 14:30 · 2026-12-24 8:00 · every 2h · every weekday 9:00 · every mon,thu 17:30 · daily at 8 · at limit reset 3:40pm · 0 9 * * 1-5";

const MINUTE = 60_000;
const MIN_EVERY_MS = MINUTE;
const MAX_AHEAD_MS = 366 * 24 * 60 * MINUTE;
/** A reset time is when the provider said; the run waits this long so the new window has opened. */
export const RESET_SETTLE_MS = MINUTE;

const UNIT_MS: Readonly<Record<string, number>> = {
  s: 1000,
  m: MINUTE,
  h: 60 * MINUTE,
  d: 24 * 60 * MINUTE,
  w: 7 * 24 * 60 * MINUTE,
};
/** One `20m`, `2 hours` or `1h` piece; the unit is the first letter (`min` and `mon...` never clash here). */
const PIECE =
  /^\s*(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|[smhdw])(?![a-z])/iu;

/** `1h30m`, `20 minutes`: the span and the text after it, or `undefined` when no span starts the text. */
function span(text: string): { ms: number; rest: string } | undefined {
  let ms = 0;
  let rest = text;
  for (;;) {
    const found = PIECE.exec(rest);
    if (found === null) break;
    ms += Number(found[1]) * (UNIT_MS[(found[2] ?? "").charAt(0).toLowerCase()] ?? 0);
    rest = rest.slice(found[0].length);
  }
  return rest === text ? undefined : { ms, rest: rest.trim() };
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const FULL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** A day's three-letter, full or plural name, to its number (Sunday is 0). */
const dayNumber = (word: string): number => {
  const name = word.toLowerCase().replace(/s$/u, "");
  const found = DAYS.findIndex((short, index) => name === short || name === FULL_DAYS[index]);
  return found;
};
const TIME = /(\d{1,2})(?::(\d{2}))?(?:\s*(am|pm))?\b/iu;

/** `9:00`, `14:30`, `9am`, `5:15 pm` as [hour, minute]. */
function clock(hour: string, minute: string | undefined, meridiem: string | undefined) {
  let h = Number(hour);
  const m = minute === undefined ? 0 : Number(minute);
  if (meridiem !== undefined) {
    if (h < 1 || h > 12) throw new ScheduleError(`“${hour}${meridiem}” is not a time of day.`);
    h = (h % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
  }
  if (h > 23 || m > 59) throw new ScheduleError(`${hour}:${minute ?? "00"} is not a time of day.`);
  return [h, m] as const;
}

/** An optional `[at] TIME` at the start of `text`; `fallback` (9:00) when there is none. */
function timeOf(text: string, fallback: readonly [number, number] = [9, 0]) {
  const found = new RegExp(`^(?:at\\s+)?${TIME.source}`, "iu").exec(text.trim());
  if (found === null) return { time: fallback, rest: text.trim() };
  return {
    time: clock(found[1] ?? "", found[2], found[3]),
    rest: text.trim().slice(found[0].length).trim(),
  };
}

function daysOf(words: string): string {
  const days = new Set<number>();
  for (const word of words.split(/\s*(?:,|and|&)\s*|\s+/iu).filter(Boolean)) {
    const day = dayNumber(word);
    if (day < 0) throw new ScheduleError(`“${word}” is not a day of the week.`);
    days.add(day);
  }
  return [...days].toSorted((a, b) => a - b).join(",");
}

const cron = (minute: number, hour: number, dow = "*") => `${minute} ${hour} * * ${dow}`;

/** Today at the given time, or the next such time (or tomorrow's when `day` says so). */
function at(now: number, [h, m]: readonly [number, number], day: "today" | "next" | "tomorrow") {
  const date = new Date(now);
  date.setHours(h, m, 0, 0);
  if (day === "tomorrow") date.setDate(date.getDate() + 1);
  else if (day === "next" && date.getTime() <= now) date.setDate(date.getDate() + 1);
  return date.getTime();
}

function fieldsOf(text: string): string[] | undefined {
  const parts = text.trim().split(/\s+/u);
  const first = parts[0] ?? "";
  const named = /^cron$/iu.test(first);
  if (!named && !/^[\d*]/u.test(first)) return undefined;
  const fields = parts.slice(named ? 1 : 0, named ? 6 : 5);
  return fields.length === 5 ? fields : undefined;
}

/**
 * The schedule a phrase starts with, and the text after it. Times are local. Throws a
 * `ScheduleError` naming the forms that work when the text starts with none of them.
 */
export function parseWhen(input: string, now: number): { rule: Rule; spec: string; rest: string } {
  const text = input.trim();
  const done = (rule: Rule, rest: string, used = text.length - rest.length) => ({
    rule,
    spec: text.slice(0, used).trim(),
    rest: rest.trim(),
  });

  let found = /^in\s+/iu.exec(text);
  if (found) {
    const after = span(text.slice(found[0].length));
    if (after === undefined) throw new ScheduleError("Say how long: in 20m, in 2 hours, in 1h30m.");
    if (after.ms < 1000 || after.ms > MAX_AHEAD_MS)
      throw new ScheduleError("A one-time schedule is from a second to a year away.");
    return done({ kind: "once", at: now + after.ms }, after.rest);
  }

  found = /^(?:every|each)\s+(?=\d)/iu.exec(text);
  if (found) {
    const after = span(text.slice(found[0].length));
    if (after === undefined) throw new ScheduleError("Say how often: every 30m, every 2 hours.");
    if (after.ms < MIN_EVERY_MS) throw new ScheduleError("The shortest repeat is every minute.");
    return done({ kind: "every", ms: after.ms }, after.rest);
  }

  found = /^(?:every\s+(minute|hour)|hourly)\b/iu.exec(text);
  if (found) {
    const rest = text.slice(found[0].length);
    return /minute/iu.test(found[1] ?? "")
      ? done({ kind: "every", ms: MINUTE }, rest)
      : done({ kind: "cron", expr: "0 * * * *" }, rest);
  }

  found =
    /^(?:every\s+)?(weekdays?|weekends?)\b/iu.exec(text) ??
    /^(?:every\s+day|daily|every\s+night)\b/iu.exec(text);
  if (found) {
    const word = (found[1] ?? "").toLowerCase();
    const days = word.startsWith("weekday") ? "1-5" : word.startsWith("weekend") ? "0,6" : "*";
    const after = timeOf(text.slice(found[0].length));
    const [h, m] = after.time;
    return done({ kind: "cron", expr: cron(m, h, days) }, after.rest);
  }

  // The host does not tell a package when the provider's usage limit resets, so the person says so.
  found =
    /^(?:at|when|after|on)\s+(?:the\s+)?(?:(?:usage|rate)\s+)?limit(?:\s+resets?)?\b\s*(?:at\s+)?/iu.exec(
      text,
    );
  if (found) {
    const rest = text.slice(found[0].length);
    if (!/^\d/u.test(rest))
      throw new ScheduleError(
        `Say when the limit resets, as your provider shows it: at limit reset 3:40pm.`,
      );
    const after = timeOf(rest);
    return done({ kind: "reset", at: at(now, after.time, "next") + RESET_SETTLE_MS }, after.rest);
  }

  found = new RegExp(
    `^every\\s+((?:${DAYS.join("|")})[a-z]*(?:\\s*(?:,|and|&)\\s*(?:${DAYS.join("|")})[a-z]*)*)`,
    "iu",
  ).exec(text);
  if (found) {
    const after = timeOf(text.slice(found[0].length));
    const [h, m] = after.time;
    return done({ kind: "cron", expr: cron(m, h, daysOf(found[1] ?? "")) }, after.rest);
  }

  found = /^(?:(today|tomorrow)(?:\s+at)?|at)\s+(?=\d)/iu.exec(text);
  if (found) {
    const after = timeOf(text.slice(found[0].length));
    const day = (found[1] ?? "").toLowerCase();
    const when = at(
      now,
      after.time,
      day === "today" ? "today" : day === "tomorrow" ? "tomorrow" : "next",
    );
    if (when <= now)
      throw new ScheduleError("That time has passed today: say tomorrow, or a later time.");
    return done({ kind: "once", at: when }, after.rest);
  }

  found = /^(?:on\s+)?(\d{4})-(\d{2})-(\d{2})(?:[\sT]+|$)/iu.exec(text);
  if (found) {
    const after = timeOf(text.slice(found[0].length));
    const date = new Date(Number(found[1]), Number(found[2]) - 1, Number(found[3]));
    if (date.getMonth() !== Number(found[2]) - 1 || date.getDate() !== Number(found[3]))
      throw new ScheduleError(`${found[1]}-${found[2]}-${found[3]} is not a date.`);
    date.setHours(after.time[0], after.time[1], 0, 0);
    const when = date.getTime();
    if (when <= now || when - now > MAX_AHEAD_MS)
      throw new ScheduleError("A one-time schedule is from now to a year away.");
    return done({ kind: "once", at: when }, after.rest);
  }

  const fields = fieldsOf(text);
  if (fields) {
    const expr = fields.join(" ");
    parseCron(expr);
    const used = /^cron\s+/iu.test(text) ? "cron " : "";
    const rest = text
      .replace(/^cron\s+/iu, "")
      .split(/\s+/u)
      .slice(5)
      .join(" ");
    return { rule: { kind: "cron", expr }, spec: `${used}${expr}`.trim(), rest: rest.trim() };
  }
  throw new ScheduleError(`When? Try: ${FORMS}.`);
}

interface CronFields {
  readonly minute: ReadonlySet<number>;
  readonly hour: ReadonlySet<number>;
  readonly day: ReadonlySet<number>;
  readonly month: ReadonlySet<number>;
  readonly weekday: ReadonlySet<number>;
  /** Whether the day and weekday fields were `*` (when both are set, either one matches). */
  readonly dayAny: boolean;
  readonly weekdayAny: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
interface Field {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  /** Three-letter names that stand for `base`, `base + 1`... */
  readonly names?: readonly string[];
  readonly base?: number;
}
const FIELDS: readonly Field[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS, base: 1 },
  { name: "day of week", min: 0, max: 7, names: DAYS, base: 0 },
];

const invalid = (field: Field, item: string) =>
  new ScheduleError(`Cron ${field.name} “${item}” is not valid.`);

function parseField(text: string, field: Field): Set<number> {
  const weekday = field.name === "day of week";
  const number = (word: string): number => {
    const named = (field.names ?? []).indexOf(word.slice(0, 3).toLowerCase());
    const value = /^[a-z]/iu.test(word) && named >= 0 ? named + (field.base ?? 0) : Number(word);
    if (
      !/^[a-z\d]+$/iu.test(word) ||
      !Number.isInteger(value) ||
      value < field.min ||
      value > field.max
    )
      throw new ScheduleError(
        `Cron ${field.name} “${word}” must be ${field.min}-${weekday ? 6 : field.max}.`,
      );
    return value;
  };
  const values = new Set<number>();
  for (const item of text.split(",")) {
    const [range = "", step, extra] = item.split("/");
    const [from = "", to, more] = range.split("-");
    if (extra !== undefined || more !== undefined || range === "") throw invalid(field, item);
    const by = step === undefined ? 1 : Number(step);
    if (!Number.isInteger(by) || by < 1)
      throw new ScheduleError(`Cron step “${step}” must be 1 or more.`);
    const any = range === "*" || range === "?";
    const start = any ? field.min : number(from);
    const last = weekday ? 6 : field.max;
    const end = any ? last : to !== undefined ? number(to) : step === undefined ? start : last;
    if (end < start) throw new ScheduleError(`Cron ${field.name} range “${item}” runs backwards.`);
    for (let value = start; value <= end; value += by) values.add(weekday ? value % 7 : value);
  }
  return values;
}

/** The five cron fields as sets; throws a `ScheduleError` naming the field that is wrong. */
function parseCron(expr: string): CronFields {
  const parts = expr.trim().split(/\s+/u);
  if (parts.length !== 5)
    throw new ScheduleError("A cron expression has five fields: minute hour day month weekday.");
  const sets = FIELDS.map((field, index) => parseField(parts[index] ?? "", field));
  return {
    minute: sets[0] ?? new Set(),
    hour: sets[1] ?? new Set(),
    day: sets[2] ?? new Set(),
    month: sets[3] ?? new Set(),
    weekday: sets[4] ?? new Set(),
    dayAny: parts[2] === "*" || parts[2] === "?",
    weekdayAny: parts[4] === "*" || parts[4] === "?",
  };
}

const dayMatches = (fields: CronFields, date: Date): boolean => {
  const byDay = fields.day.has(date.getDate());
  const byWeekday = fields.weekday.has(date.getDay());
  return fields.dayAny || fields.weekdayAny ? byDay && byWeekday : byDay || byWeekday;
};

/** The first local minute after `after` that the cron expression names, or `null` within five years. */
export function nextCron(expr: string, after: number): number | null {
  const fields = parseCron(expr);
  const date = new Date(after);
  date.setSeconds(0, 0);
  date.setMinutes(date.getMinutes() + 1);
  const limit = after + 5 * 366 * 24 * 60 * MINUTE;
  while (date.getTime() <= limit) {
    if (!fields.month.has(date.getMonth() + 1)) {
      date.setMonth(date.getMonth() + 1, 1);
      date.setHours(0, 0, 0, 0);
    } else if (!dayMatches(fields, date)) {
      date.setDate(date.getDate() + 1);
      date.setHours(0, 0, 0, 0);
    } else if (!fields.hour.has(date.getHours())) date.setHours(date.getHours() + 1, 0, 0, 0);
    else if (!fields.minute.has(date.getMinutes())) date.setMinutes(date.getMinutes() + 1);
    else return date.getTime();
  }
  return null;
}

/** The first time the rule fires, counting from `now`. */
export function firstRun(rule: Rule, now: number): number | null {
  return rule.kind === "once" || rule.kind === "reset"
    ? rule.at
    : rule.kind === "every"
      ? now + rule.ms
      : nextCron(rule.expr, now);
}

/** The time after one that fired at `now`; `null` once a one-time rule has fired. */
export function nextRun(rule: Rule, now: number): number | null {
  return rule.kind === "once" || rule.kind === "reset" ? null : firstRun(rule, now);
}

const two = (n: number) => String(n).padStart(2, "0");
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** `today 14:05`, `tomorrow 09:00`, `Mon 09:00` within a week, `Dec 3 09:00` further out. */
export function whenText(time: number, now: number): string {
  const date = new Date(time);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(time).setHours(0, 0, 0, 0) - start.getTime()) / 86_400_000);
  const hm = `${two(date.getHours())}:${two(date.getMinutes())}`;
  if (days === 0) return `today ${hm}`;
  if (days === 1) return `tomorrow ${hm}`;
  if (days > 1 && days < 7) return `${DAY_NAMES[date.getDay()]} ${hm}`;
  return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()} ${hm}`;
}

/** `in 20 min`, `in 3 h`, `in 2 days`, or `overdue`. */
export function inText(time: number, now: number): string {
  const ms = time - now;
  if (ms <= 0) return "due now";
  if (ms < 90_000) return `in ${Math.ceil(ms / 1000)} s`;
  if (ms < 90 * MINUTE) return `in ${Math.round(ms / MINUTE)} min`;
  if (ms < 36 * 60 * MINUTE) return `in ${Math.round(ms / (60 * MINUTE))} h`;
  return `in ${Math.round(ms / (24 * 60 * MINUTE))} days`;
}
