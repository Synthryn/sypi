/**
 * The stats ledger: daily totals of what the runtime's saved requests, the session catalogue and
 * live activity showed. A request is dated by the finish time the runtime recorded on its receipt;
 * receipts saved before that was recorded land under `UNDATED` and are counted but never drawn on
 * a day.
 */

/** The day key of requests whose date nobody observed. */
export const UNDATED = "undated";

/** What one model, under one provider API, used on one day. */
export interface Tally {
  requests: number;
  input: number;
  output: number;
  /** Input tokens served from a provider cache; part of `input`. */
  cached: number;
  /** US dollars the providers reported. */
  cost: number;
  /** Requests that reported a cost. */
  costed: number;
}

export interface ModelDay extends Tally {
  readonly provider: string;
  readonly model: string | null;
}

export interface ToolDay {
  calls: number;
  failures: number;
}

export interface DayStats {
  /** By `provider` + NUL + `model`. */
  models: Record<string, ModelDay>;
  tools: Record<string, ToolDay>;
  messages: number;
  /** Ids of the sessions that did anything this day. */
  sessions: string[];
}

/** How far one session's saved requests were read; requests are read newest first. */
export interface SessionMark {
  /** Newest and oldest request sequence read. */
  high: string;
  low: string;
  /** The oldest request was read: nothing lies below `low`. */
  end: boolean;
}

export interface Ledger {
  readonly version: 2;
  readonly days: Record<string, DayStats>;
  readonly sessions: Record<string, SessionMark>;
}

/** One request, reduced from its receipts. `null`: no provider reported the number. */
export interface RequestRow {
  readonly provider: string;
  readonly model: string | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly cached: number | null;
  readonly cost: number | null;
}

export const emptyLedger = (): Ledger => ({ version: 2, days: {}, sessions: {} });

const emptyDay = (): DayStats => ({ models: {}, tools: {}, messages: 0, sessions: [] });

/** `YYYY-MM-DD` of `ms`, on the local calendar or UTC's. */
export function dayKey(ms: number, utc: boolean): string {
  const date = new Date(ms);
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const day = utc ? date.getUTCDate() : date.getDate();
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dayOf(ledger: Ledger, key: string): DayStats {
  return (ledger.days[key] ??= emptyDay());
}

function touch(day: DayStats, session: string): void {
  if (!day.sessions.includes(session)) day.sessions.push(session);
}

/** Adds one request to `day` (`UNDATED` for none). */
export function addRequest(ledger: Ledger, day: string, session: string, row: RequestRow): void {
  const stats = dayOf(ledger, day);
  touch(stats, session);
  const key = `${row.provider}\0${row.model ?? ""}`;
  const tally = (stats.models[key] ??= {
    provider: row.provider,
    model: row.model,
    requests: 0,
    input: 0,
    output: 0,
    cached: 0,
    cost: 0,
    costed: 0,
  });
  tally.requests += 1;
  tally.input += row.input ?? 0;
  tally.output += row.output ?? 0;
  tally.cached += row.cached ?? 0;
  if (row.cost !== null) {
    tally.cost += row.cost;
    tally.costed += 1;
  }
}

export function addTool(ledger: Ledger, day: string, session: string, name: string, ok: boolean) {
  const stats = dayOf(ledger, day);
  touch(stats, session);
  const tool = (stats.tools[name] ??= { calls: 0, failures: 0 });
  tool.calls += 1;
  if (!ok) tool.failures += 1;
}

export function addMessage(ledger: Ledger, day: string, session: string): void {
  const stats = dayOf(ledger, day);
  touch(stats, session);
  stats.messages += 1;
}

/** Drops dated days older than the `keep` newest calendar days ending at `today`. */
export function prune(ledger: Ledger, today: string, keep: number): void {
  const [year = 0, month = 1, day = 1] = today.split("-").map(Number);
  const floor = new Date(Date.UTC(year, month - 1, day - keep + 1)).toISOString().slice(0, 10);
  for (const key of Object.keys(ledger.days)) {
    if (key !== UNDATED && key < floor) Reflect.deleteProperty(ledger.days, key);
  }
}

/**
 * Reads a stored ledger; `undefined` when `text` is not one. A version 1 ledger dated requests
 * by when this client saw them finish; its request tallies and read marks are dropped so history is
 * read again under the runtime's own finish times, while live tool and message counts stay.
 */
export function readLedger(text: string): Ledger | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Partial<Ledger> & { version?: number };
    if (typeof record.days !== "object" || record.days === null) return undefined;
    if (record.version === 2) {
      return { version: 2, days: record.days, sessions: record.sessions ?? {} };
    }
    if (record.version !== 1) return undefined;
    const days: Record<string, DayStats> = {};
    for (const [key, stats] of Object.entries(record.days)) {
      if (key !== UNDATED) days[key] = { ...stats, models: {} };
    }
    return { version: 2, days, sessions: {} };
  } catch {
    return undefined;
  }
}

/** For a reader that only looks: anything that is not a ledger reads as empty. */
export function parseLedger(text: string | undefined): Ledger {
  return (text === undefined ? undefined : readLedger(text)) ?? emptyLedger();
}
