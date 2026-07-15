/**
 * jardopi-core/session-usage — session token + cost accounting (L1 shared).
 *
 * Pure, host-call-free folds over `ctx.sessionManager.getEntries()`: they read
 * the per-assistant-message `usage` Pi persists (input/output/cacheRead and a
 * `cost.total`) and never mutate it. Promoted out of jardopi-statusline once
 * jardopi-context (T-107) became a second consumer — the second-consumer rule
 * (PLAN Part 1.5 §3): logic two extensions must share lives in core, since an
 * extension may import only core (L1). `sessionCost` keeps its injected
 * `isOAuth` predicate so core stays free of any `ctx.modelRegistry` platform
 * call — the caller supplies it.
 */

export interface SessionTotals {
  input: number;
  output: number;
  cacheRead: number;
}

/** Narrow a session entry to an assistant message with a usage object. */
export function assistantUsageMessage(
  entry: unknown,
): { record: Record<string, unknown>; usage: Record<string, unknown> } | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "message") return undefined;
  const message = record["message"];
  if (typeof message !== "object" || message === null) return undefined;
  const msg = message as Record<string, unknown>;
  if (msg["role"] !== "assistant") return undefined;
  const usage = msg["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  return { record: msg, usage: usage as Record<string, unknown> };
}

/** Sum assistant-message token usage across session entries (provider-agnostic). */
export function sessionTotals(entries: readonly unknown[]): SessionTotals | undefined {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let seen = false;
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const u = msg.usage;
    if (typeof u["input"] === "number") input += u["input"];
    if (typeof u["output"] === "number") output += u["output"];
    if (typeof u["cacheRead"] === "number") cacheRead += u["cacheRead"];
    seen = true;
  }
  return seen ? { input, output, cacheRead } : undefined;
}

/**
 * Session cost counting only API-billed turns. OAuth (subscription) turns
 * contribute $0; every other turn sums `usage.cost.total`. Read-side filter —
 * persisted usage is never mutated.
 */
export function sessionCost(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): number | undefined {
  let cost = 0;
  let seen = false;
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    seen = true;
    const provider = msg.record["provider"];
    const model = msg.record["model"];
    if (typeof provider === "string" && typeof model === "string" && isOAuth(provider, model)) {
      continue;
    }
    const usageCost = msg.usage["cost"];
    if (typeof usageCost === "object" && usageCost !== null) {
      const total = (usageCost as Record<string, unknown>)["total"];
      if (typeof total === "number") cost += total;
    }
  }
  return seen ? cost : undefined;
}

/** Main-agent tokens/sec from a streaming assistant message vs its request-start timestamp. */
export function computeTps(message: unknown, now: number): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const m = message as Record<string, unknown>;
  const usage = m["usage"];
  const ts = m["timestamp"];
  if (typeof usage !== "object" || usage === null || typeof ts !== "number") return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  if (typeof output !== "number") return undefined;
  const seconds = (now - ts) / 1000;
  if (seconds <= 0) return undefined;
  return output / seconds;
}
