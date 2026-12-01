import type { StatsConfig } from "../../config/domains/stats.ts";
import { dayKey, parseLedger } from "../ledger/ledger.ts";

export interface Today {
  readonly requests: number;
  /** Input plus output tokens. */
  readonly tokens: number;
  /** US dollars the providers reported. */
  readonly cost: number;
}

/** What the stats ledger holds for today, or `undefined` while it has no request today. */
export function todayUsage(
  ledgerText: string | undefined,
  now: number,
  utc: StatsConfig["utc"],
): Today | undefined {
  const day = parseLedger(ledgerText).days[dayKey(now, utc)];
  if (day === undefined) return undefined;
  let requests = 0;
  let tokens = 0;
  let cost = 0;
  for (const model of Object.values(day.models)) {
    requests += model.requests;
    tokens += model.input + model.output;
    cost += model.cost;
  }
  return requests === 0 ? undefined : { requests, tokens, cost };
}
