import { isRecord } from "./text.ts";

/** What a package's own submitted turns have used so far. */
export interface Spend {
  readonly tokens: number;
  readonly costUsd: number;
  /** Some call had no price, so `costUsd` is less than the real cost. */
  readonly unpriced: boolean;
}

/** Zero means no limit. */
export interface Budget {
  readonly usageBudget: number;
  readonly maxCostUsd: number;
}

export const NO_SPEND: Spend = Object.freeze({ tokens: 0, costUsd: 0, unpriced: false });
export const DEFAULT_MAX_TOKENS = 2_000_000;

const amount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** A submitted turn that did not finish. `addSpend` counts what it used before it stopped. */
export class TurnError extends Error {
  readonly usage: unknown;
  constructor(
    answer: { readonly status: string; readonly reason?: string | null; readonly value: unknown },
    message = `${answer.status}${answer.reason ? ` (${answer.reason})` : ""}`,
  ) {
    super(message);
    this.usage = isRecord(answer.value) ? answer.value["usage"] : undefined;
  }
}

/** `spend` plus the `usage` of one `model.submit` answer's value, or of a `TurnError`. */
export function addSpend(spend: Spend, answer: unknown): Spend {
  const usage = isRecord(answer) && isRecord(answer["usage"]) ? answer["usage"] : {};
  return {
    tokens: spend.tokens + amount(usage["tokens"]),
    costUsd: spend.costUsd + amount(usage["costUsd"]),
    unpriced: spend.unpriced || usage["unpriced"] === true,
  };
}

/** The `usageBudget` (integer) and `maxCostUsd` (text, blank for none) settings of a package. */
export function budgetOf(config: Record<string, unknown>): Budget {
  const tokens = config["usageBudget"];
  const cost = config["maxCostUsd"];
  const usd = typeof cost === "string" && cost.trim() !== "" ? Number(cost) : (cost ?? 0);
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0)
    throw new Error(`maxCostUsd must be a number of US dollars, not ${String(cost)}`);
  return {
    usageBudget:
      typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0
        ? tokens
        : DEFAULT_MAX_TOKENS,
    maxCostUsd: usd,
  };
}

/** Why the budget is used up, or `undefined` while there is some left. */
export function overBudget(spend: Spend, budget: Budget): string | undefined {
  if (budget.maxCostUsd > 0 && spend.costUsd >= budget.maxCostUsd)
    return `reached the cost budget of $${budget.maxCostUsd}`;
  if (budget.maxCostUsd > 0 && spend.unpriced)
    return `cannot check the cost budget of $${budget.maxCostUsd} (a model it used has no price)`;
  if (budget.usageBudget > 0 && spend.tokens >= budget.usageBudget)
    return `reached the budget of ${budget.usageBudget} tokens`;
  return undefined;
}

export function spendText({ tokens, costUsd, unpriced }: Spend): string {
  const cost = unpriced
    ? costUsd > 0
      ? `at least $${costUsd.toFixed(4)}`
      : "cost unknown"
    : `$${costUsd.toFixed(4)}`;
  return `${tokens} tokens, ${cost}`;
}
