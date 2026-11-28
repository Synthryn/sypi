import type { Configuration } from "./config.ts";
import { dayKey, type Ledger } from "./ledger.ts";

export type Period = "session" | "day" | "month";
export type Level = "ok" | "warn" | "stop";
export interface Meter {
  readonly period: Period;
  readonly kind: "money" | "tokens";
  /** `YYYY-MM-DD`, `YYYY-MM` or the session id: what this meter counts. */
  readonly id: string;
  /** Spent dollars or tokens used. */
  readonly used: number;
  /** The limit in dollars or tokens, raise included. */
  readonly limit: number;
  readonly percent: number;
  /** The highest warning threshold reached (100 once the limit is). 0 below all of them. */
  readonly crossed: number;
  readonly level: Level;
}

/** Every configured limit with how much of it is used for this session at `now`. */
export function meters(
  config: Configuration,
  ledger: Ledger,
  sessionId: string,
  now: number,
): readonly Meter[] {
  const today = dayKey(now, config.utc);
  const session = ledger.session(sessionId);
  const rows = [
    ["session", sessionId, session, config.sessionLimit, config.sessionTokenLimit],
    ["day", today, ledger.total(today), config.dailyLimit, config.dailyTokenLimit],
    [
      "month",
      today.slice(0, 7),
      ledger.total(today.slice(0, 7)),
      config.monthlyLimit,
      config.monthlyTokenLimit,
    ],
  ] as const;
  const out: Meter[] = [];
  for (const [period, id, totals, money, tokens] of rows) {
    const make = (kind: Meter["kind"], used: number, base: number, extra: number) => {
      if (base <= 0) return;
      const limit = base + extra;
      const percent = (used / limit) * 100;
      const crossed =
        percent >= 100 ? 100 : (config.warnThresholds.findLast((at) => percent >= at) ?? 0);
      out.push({
        period,
        kind,
        id,
        used,
        limit,
        percent,
        crossed,
        level: percent >= 100 ? "stop" : crossed > 0 ? "warn" : "ok",
      });
    };
    make("money", totals.usd, money / config.currencyRate, session.raiseUsd);
    make("tokens", totals.input + totals.output, tokens, session.raiseTokens);
  }
  return out;
}

/** The meters that refuse the next request; none when the hard stop is off. */
export const blocking = (config: Configuration, all: readonly Meter[]): readonly Meter[] =>
  config.hardStop ? all.filter((meter) => meter.level === "stop") : [];

/** The most used meter: what the status line shows. */
export const tightest = (all: readonly Meter[]): Meter | undefined =>
  all.toSorted((a, b) => b.percent - a.percent)[0];
