/**
 * jardopi-core/session-usage — session token + cost accounting (L1 shared).
 * Pure folds over `ctx.sessionManager.getEntries()`; `sessionCost` takes an
 * injected `isOAuth` predicate so core stays free of any `ctx.modelRegistry` call.
 */

export interface SessionTotals {
  input: number;
  output: number;
  cacheRead: number;
  /** Cache-creation (cache-write) tokens — the `cache_creation` side of prompt caching. */
  cacheWrite: number;
}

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
  let cacheWrite = 0;
  let seen = false;
  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg === undefined) continue;
    const u = msg.usage;
    if (typeof u["input"] === "number") input += u["input"];
    if (typeof u["output"] === "number") output += u["output"];
    if (typeof u["cacheRead"] === "number") cacheRead += u["cacheRead"];
    if (typeof u["cacheWrite"] === "number") cacheWrite += u["cacheWrite"];
    seen = true;
  }
  return seen ? { input, output, cacheRead, cacheWrite } : undefined;
}

/**
 * Cache-hit rate: cached-read tokens over all input-side tokens (including
 * cache writes — omitting them overstates the rate). Undefined if idle.
 */
export function cacheHitPercent(totals: SessionTotals | undefined): number | undefined {
  if (totals === undefined) return undefined;
  const inputSide = totals.input + totals.cacheRead + totals.cacheWrite;
  if (inputSide <= 0) return undefined;
  return (totals.cacheRead / inputSide) * 100;
}

/** Session cost counting only API-billed turns; OAuth (subscription) turns contribute $0. */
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

// ── single-pass session fold ─────────────────────────────────────────────────

/**
 * Everything the statusline reads off the transcript, collapsed into ONE
 * forward pass instead of several independent O(n) scans. Subagent tok/s is
 * time-sensitive, so it's derived from `now` at read time (see {@link createSessionFold}).
 */
export interface SessionFold {
  totals: SessionTotals | undefined;
  cost: number | undefined;
  activeGoal: string | undefined;
  activeAgent: string | undefined;
  subagentTps: number | undefined;
  fuckit: boolean;
  ultracode: boolean;
}

/**
 * Subagent heartbeat contract, mirrored here since L1 forbids importing the
 * producer extension's own constants.
 */
const SUBAGENT_STALE_MS = 30_000;
const SUBAGENT_TPS_WINDOW_SECONDS = 10;

/** The now-independent result of one forward pass (memoizable by entries identity). */
interface SessionWalk {
  totals: SessionTotals | undefined;
  cost: number | undefined;
  activeGoal: string | undefined;
  activeAgent: string | undefined;
  fuckit: boolean;
  ultracode: boolean;
  /** Latest `jardopi.subagents.usage` heartbeat data (tok/s derived per-read from `now`). */
  subagentUsage: Record<string, unknown> | undefined;
}

/** Active goal text from the latest `jardopi.goal` record (mirrors the old readActiveGoal). */
function deriveGoal(data: Record<string, unknown> | undefined): string | undefined {
  if (data === undefined) return undefined;
  const goal = data["goal"];
  if (typeof goal === "object" && goal !== null && "text" in goal) {
    return String((goal as { text: unknown }).text);
  }
  return undefined;
}

/** Acting agent name from the latest `jardopi.subagents.active` record. */
function deriveAgent(data: Record<string, unknown> | undefined): string | undefined {
  const name = data?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
}

/** Subagent tok/s from the latest heartbeat, honoring staleness against `now`. */
function deriveSubagentTps(
  data: Record<string, unknown> | undefined,
  now: number,
): number | undefined {
  if (data === undefined) return undefined;
  const at = data["at"];
  if (typeof at === "number" && now - at > SUBAGENT_STALE_MS) return undefined;
  const tokens = data["tokensLast10s"];
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  const active = data["active"];
  if (typeof active === "number" && active <= 0) return undefined;
  return tokens / SUBAGENT_TPS_WINDOW_SECONDS;
}

/** One forward pass: totals + cost accumulation plus the latest record per contract. */
function walkSession(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): SessionWalk {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalsSeen = false;
  let cost = 0;
  let costSeen = false;
  let goalData: Record<string, unknown> | undefined;
  let activeData: Record<string, unknown> | undefined;
  let usageData: Record<string, unknown> | undefined;
  let fuckitData: Record<string, unknown> | undefined;
  let ultraData: Record<string, unknown> | undefined;

  for (const entry of entries) {
    const msg = assistantUsageMessage(entry);
    if (msg !== undefined) {
      const u = msg.usage;
      if (typeof u["input"] === "number") input += u["input"];
      if (typeof u["output"] === "number") output += u["output"];
      if (typeof u["cacheRead"] === "number") cacheRead += u["cacheRead"];
      if (typeof u["cacheWrite"] === "number") cacheWrite += u["cacheWrite"];
      totalsSeen = true;
      costSeen = true;
      const provider = msg.record["provider"];
      const model = msg.record["model"];
      if (
        !(typeof provider === "string" && typeof model === "string" && isOAuth(provider, model))
      ) {
        const usageCost = msg.usage["cost"];
        if (typeof usageCost === "object" && usageCost !== null) {
          const total = (usageCost as Record<string, unknown>)["total"];
          if (typeof total === "number") cost += total;
        }
      }
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    if (rec["type"] !== "custom") continue;
    const rawData = rec["data"];
    const data =
      typeof rawData === "object" && rawData !== null
        ? (rawData as Record<string, unknown>)
        : undefined;
    switch (rec["customType"]) {
      case "jardopi.goal":
        goalData = data;
        break;
      case "jardopi.subagents.active":
        activeData = data;
        break;
      case "jardopi.subagents.usage":
        usageData = data;
        break;
      case "jardopi.fuckit":
        fuckitData = data;
        break;
      case "jardopi.ultracode":
        ultraData = data;
        break;
      default:
        break;
    }
  }

  return {
    totals: totalsSeen ? { input, output, cacheRead, cacheWrite } : undefined,
    cost: costSeen ? cost : undefined,
    activeGoal: deriveGoal(goalData),
    activeAgent: deriveAgent(activeData),
    fuckit: fuckitData?.["bypass"] === true,
    ultracode: ultraData?.["on"] === true,
    subagentUsage: usageData,
  };
}

/**
 * Single-pass fold over the transcript (pure). Equivalent to running
 * `sessionTotals`, `sessionCost`, and the statusline's five contract readers,
 * but in one walk.
 */
export function foldSessionUsage(
  entries: readonly unknown[],
  now: number,
  isOAuth: (provider: string, modelId: string) => boolean,
): SessionFold {
  const walk = walkSession(entries, isOAuth);
  return {
    totals: walk.totals,
    cost: walk.cost,
    activeGoal: walk.activeGoal,
    activeAgent: walk.activeAgent,
    fuckit: walk.fuckit,
    ultracode: walk.ultracode,
    subagentTps: deriveSubagentTps(walk.subagentUsage, now),
  };
}

/** A memoized {@link foldSessionUsage} — reuses the walk while the transcript is unchanged. */
export interface SessionFoldReader {
  read(
    entries: readonly unknown[],
    now: number,
    isOAuth: (provider: string, modelId: string) => boolean,
  ): SessionFold;
}

/**
 * A fold reader that memoizes the forward pass by entries array identity and
 * length. Only subagent tok/s is re-derived from `now` on every read.
 */
export function createSessionFold(): SessionFoldReader {
  let cacheEntries: readonly unknown[] | undefined;
  let cacheLen = -1;
  let walk: SessionWalk | undefined;
  return {
    read(entries, now, isOAuth): SessionFold {
      if (walk === undefined || entries !== cacheEntries || entries.length !== cacheLen) {
        walk = walkSession(entries, isOAuth);
        cacheEntries = entries;
        cacheLen = entries.length;
      }
      return {
        totals: walk.totals,
        cost: walk.cost,
        activeGoal: walk.activeGoal,
        activeAgent: walk.activeAgent,
        fuckit: walk.fuckit,
        ultracode: walk.ultracode,
        subagentTps: deriveSubagentTps(walk.subagentUsage, now),
      };
    },
  };
}

/** One sliding-window sample: cumulative output tokens observed at `at` (epoch ms). */
export interface TpsSample {
  at: number;
  output: number;
}

/** Window the live rate is computed over; samples older than this decay off. */
export const TPS_WINDOW_MS = 10_000;

/** Cumulative `usage.output` from a (possibly streaming) assistant message. */
function messageOutputTokens(message: unknown): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const usage = (message as Record<string, unknown>)["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  return typeof output === "number" ? output : undefined;
}

/** Live main-agent tokens/sec over a recent window of `message_update` samples. */
export interface TpsTracker {
  /** Record a message's cumulative output at `now`; non-usage input is ignored. */
  sample(message: unknown, now: number): void;
  /** Tokens/sec across the samples still inside the window; undefined when idle/stale. */
  rate(now: number): number | undefined;
  /** Forget all samples (turn end). */
  reset(): void;
}

/**
 * Windowed streaming rate: reports the delta over the last `windowMs`
 * measured against NOW, so a pause visibly decays instead of averaging over
 * thinking time. Time is always injected — no host clock, so tests never sleep.
 */
export function createTpsTracker(windowMs: number = TPS_WINDOW_MS): TpsTracker {
  let samples: TpsSample[] = [];
  const prune = (now: number): void => {
    const cutoff = now - windowMs;
    let start = 0;
    while (start < samples.length) {
      const sample = samples[start];
      if (sample === undefined || sample.at >= cutoff) break;
      start += 1;
    }
    if (start > 0) samples = samples.slice(start);
  };
  return {
    sample(message: unknown, now: number): void {
      const output = messageOutputTokens(message);
      if (output === undefined) return;
      const last = samples[samples.length - 1];
      // Cumulative output dropped → a new assistant message began; restart.
      if (last !== undefined && output < last.output) samples = [];
      samples.push({ at: now, output });
      prune(now);
    },
    rate(now: number): number | undefined {
      prune(now);
      const first = samples[0];
      const last = samples[samples.length - 1];
      if (first === undefined || last === undefined || first === last) return undefined;
      // Denominator runs to NOW, not the last sample: when streaming pauses the
      // rate visibly decays toward zero instead of freezing at the last delta
      // (samples older than the window still prune off, so it ends undefined).
      const seconds = (Math.max(now, last.at) - first.at) / 1000;
      if (seconds <= 0) return undefined;
      return (last.output - first.output) / seconds;
    },
    reset(): void {
      samples = [];
    },
  };
}
