import { dayKey, UNDATED, type Ledger } from "../../features/ledger/ledger.ts";

export interface DayFigures {
  readonly day: string;
  readonly requests: number;
  readonly tokens: number;
  readonly cost: number;
  readonly sessions: number;
  readonly messages: number;
}

export interface ModelRow {
  readonly provider: string;
  readonly model: string | null;
  readonly requests: number;
  readonly tokens: number;
  readonly cost: number | null;
  /** Some requests reported a cost and some did not. */
  readonly costPartial: boolean;
}

export interface ToolRow {
  readonly name: string;
  readonly calls: number;
  readonly failures: number;
}

export interface StatsReport {
  /** Every day of the range, oldest first, zeros included. */
  readonly days: readonly DayFigures[];
  readonly models: readonly ModelRow[];
  readonly tools: readonly ToolRow[];
  readonly requests: number;
  readonly input: number;
  readonly output: number;
  /** `null`: no request in the range reported a cost. */
  readonly cost: number | null;
  readonly costPartial: boolean;
  /** Share of input tokens served from a cache; `null` with no input. */
  readonly cacheHit: number | null;
  /** Distinct sessions with any activity in the range. */
  readonly sessions: number;
  readonly messages: number;
  /** Requests read from history that carry no date. */
  readonly undated: number;
}

/** The `count` calendar days ending at `now`, oldest first. */
export function rangeDays(now: number, count: number, utc: boolean): string[] {
  const keys: string[] = [];
  const base = new Date(now);
  for (let back = count - 1; back >= 0; back--) {
    const day = new Date(base);
    if (utc) day.setUTCDate(day.getUTCDate() - back);
    else day.setDate(day.getDate() - back);
    keys.push(dayKey(day.getTime(), utc));
  }
  return keys;
}

/** Totals of the last `count` days. Reads only the days of the range, never the whole ledger. */
export function aggregate(
  ledger: Ledger,
  options: { readonly now: number; readonly days: number; readonly utc: boolean },
): StatsReport {
  const models = new Map<string, { row: ModelRow; costed: number }>();
  const tools = new Map<string, ToolRow>();
  const sessions = new Set<string>();
  let requests = 0;
  let input = 0;
  let output = 0;
  let cached = 0;
  let cost = 0;
  let costed = 0;
  let messages = 0;
  const days = rangeDays(options.now, options.days, options.utc).map((day): DayFigures => {
    const stats = ledger.days[day];
    if (stats === undefined) {
      return { day, requests: 0, tokens: 0, cost: 0, sessions: 0, messages: 0 };
    }
    let dayRequests = 0;
    let dayTokens = 0;
    let dayCost = 0;
    for (const [key, tally] of Object.entries(stats.models)) {
      dayRequests += tally.requests;
      dayTokens += tally.input + tally.output;
      dayCost += tally.cost;
      input += tally.input;
      output += tally.output;
      cached += tally.cached;
      cost += tally.cost;
      costed += tally.costed;
      const held = models.get(key);
      const total = (held?.row.requests ?? 0) + tally.requests;
      const costs = (held?.costed ?? 0) + tally.costed;
      models.set(key, {
        costed: costs,
        row: {
          provider: tally.provider,
          model: tally.model,
          requests: total,
          tokens: (held?.row.tokens ?? 0) + tally.input + tally.output,
          cost: costs === 0 ? null : (held?.row.cost ?? 0) + tally.cost,
          costPartial: costs > 0 && costs < total,
        },
      });
    }
    for (const [name, tally] of Object.entries(stats.tools)) {
      const held = tools.get(name);
      tools.set(name, {
        name,
        calls: (held?.calls ?? 0) + tally.calls,
        failures: (held?.failures ?? 0) + tally.failures,
      });
    }
    for (const id of stats.sessions) sessions.add(id);
    messages += stats.messages;
    requests += dayRequests;
    return {
      day,
      requests: dayRequests,
      tokens: dayTokens,
      cost: dayCost,
      sessions: stats.sessions.length,
      messages: stats.messages,
    };
  });
  const undated = Object.values(ledger.days[UNDATED]?.models ?? {}).reduce(
    (sum, tally) => sum + tally.requests,
    0,
  );
  return {
    days,
    models: [...models.values()]
      .map((entry) => entry.row)
      .toSorted((a, b) => b.tokens - a.tokens || b.requests - a.requests),
    tools: [...tools.values()].toSorted(
      (a, b) => b.calls - a.calls || a.name.localeCompare(b.name),
    ),
    requests,
    input,
    output,
    cost: costed === 0 ? null : cost,
    costPartial: costed > 0 && costed < requests,
    cacheHit: input === 0 ? null : cached / input,
    sessions: sessions.size,
    messages,
    undated,
  };
}
