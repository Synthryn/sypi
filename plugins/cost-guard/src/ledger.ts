import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Configuration, Price } from "./config.ts";

export interface Totals {
  n: number;
  input: number;
  output: number;
  cached: number;
  usd: number;
  /** Requests whose cost was unknown (no reported cost and no price for the model). */
  unpriced: number;
}
export interface Session extends Totals {
  at: number;
  /** Extra allowance the user granted this session over every limit, in USD and tokens. */
  raiseUsd: number;
  raiseTokens: number;
}
interface Data {
  v: 1;
  days: Record<string, Record<string, Totals>>;
  sessions: Record<string, Session>;
  /** Effect ids already counted, newest last, so a redelivered event is not counted twice. */
  seen: string[];
  /** Warnings already raised, so each threshold speaks once per period and limit. */
  alerts: string[];
}
export interface Usage {
  readonly input: number | null;
  readonly output: number | null;
  readonly cached: number | null;
  readonly costUsd: number | null;
}

const SEEN = 256;
const ALERTS = 256;
const SESSIONS = 200;
const empty = (): Totals => ({ n: 0, input: 0, output: 0, cached: 0, usd: 0, unpriced: 0 });
const add = (into: Totals, from: Totals) => {
  into.n += from.n;
  into.input += from.input;
  into.output += from.output;
  into.cached += from.cached;
  into.usd += from.usd;
  into.unpriced += from.unpriced;
};

/** Local (or UTC) calendar day of an instant: `YYYY-MM-DD`. */
const part = (value: number) => String(value).padStart(2, "0");
export function dayKey(at: number, utc: boolean): string {
  const date = new Date(at);
  return utc
    ? `${date.getUTCFullYear()}-${part(date.getUTCMonth() + 1)}-${part(date.getUTCDate())}`
    : `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}`;
}

function priceOf(prices: readonly Price[], model: string): Price | undefined {
  const exact = prices.find((price) => price.model === model);
  if (exact) return exact;
  return prices
    .filter((price) => price.model.endsWith("*") && model.startsWith(price.model.slice(0, -1)))
    .toSorted((a, b) => b.model.length - a.model.length)[0];
}

/** The call's cost in USD: what the provider reported, else the configured price, else null. */
export function costOf(config: Configuration, model: string, usage: Usage): number | null {
  if (usage.costUsd !== null) return usage.costUsd;
  const price = priceOf(config.prices, model);
  if (!price) return null;
  const cached = Math.min(usage.cached ?? 0, usage.input ?? 0);
  const fresh = (usage.input ?? 0) - cached;
  return (
    (fresh * price.input +
      cached * (price.cachedInput ?? price.input) +
      (usage.output ?? 0) * price.output) /
    1_000_000
  );
}

/** The spend ledger: per-day per-model totals, per-session totals and the user's raises, kept in one small file. */
export class Ledger {
  private data: Data = { v: 1, days: {}, sessions: {}, seen: [], alerts: [] };
  private readonly file: string;

  constructor(directory: string) {
    this.file = join(directory, "ledger.json");
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Data;
      if (parsed.v === 1) this.data = parsed;
    } catch {
      // A missing or unreadable file is an empty ledger; the next record rewrites it.
    }
  }

  private save(): void {
    mkdirSync(join(this.file, ".."), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.data));
    renameSync(temp, this.file);
  }

  /** Counts one finished call; false when its effect was already counted. */
  record(
    call: { sessionId: string; model: string; effectId: string; at: number; day: string },
    usage: Usage,
    usd: number | null,
    retainDays: number,
  ): boolean {
    if (this.data.seen.includes(call.effectId)) return false;
    this.data.seen = [...this.data.seen, call.effectId].slice(-SEEN);
    const delta: Totals = {
      n: 1,
      input: usage.input ?? 0,
      output: usage.output ?? 0,
      cached: usage.cached ?? 0,
      usd: usd ?? 0,
      unpriced: usd === null ? 1 : 0,
    };
    const day = (this.data.days[call.day] ??= {});
    add((day[call.model] ??= empty()), delta);
    const session = (this.data.sessions[call.sessionId] ??= {
      ...empty(),
      at: call.at,
      raiseUsd: 0,
      raiseTokens: 0,
    });
    add(session, delta);
    session.at = call.at;
    this.prune(retainDays);
    this.save();
    return true;
  }

  private prune(retainDays: number): void {
    const keep = new Set(Object.keys(this.data.days).toSorted().slice(-retainDays));
    this.data.days = Object.fromEntries(
      Object.entries(this.data.days).filter(([key]) => keep.has(key)),
    );
    this.data.sessions = Object.fromEntries(
      Object.entries(this.data.sessions)
        .toSorted((a, b) => b[1].at - a[1].at)
        .slice(0, SESSIONS),
    );
  }

  session(sessionId: string): Session {
    return this.data.sessions[sessionId] ?? { ...empty(), at: 0, raiseUsd: 0, raiseTokens: 0 };
  }

  /** Grants the session `usd` dollars and `tokens` tokens over every limit. */
  raise(sessionId: string, usd: number, tokens: number, at: number): void {
    const session = (this.data.sessions[sessionId] ??= {
      ...empty(),
      at,
      raiseUsd: 0,
      raiseTokens: 0,
    });
    session.raiseUsd += usd;
    session.raiseTokens += tokens;
    this.save();
  }

  /** Per-model totals of the keys that start with `prefix` (`YYYY-MM-DD` or `YYYY-MM`). */
  models(prefix: string): ReadonlyMap<string, Totals> {
    const out = new Map<string, Totals>();
    for (const [key, models] of Object.entries(this.data.days))
      if (key.startsWith(prefix))
        for (const [model, totals] of Object.entries(models)) {
          const sum = out.get(model) ?? empty();
          add(sum, totals);
          out.set(model, sum);
        }
    return out;
  }

  total(prefix: string): Totals {
    const sum = empty();
    for (const totals of this.models(prefix).values()) add(sum, totals);
    return sum;
  }

  /** Marks a warning as raised; true the first time. */
  alert(key: string): boolean {
    if (this.data.alerts.includes(key)) return false;
    this.data.alerts = [...this.data.alerts, key].slice(-ALERTS);
    this.save();
    return true;
  }
}
