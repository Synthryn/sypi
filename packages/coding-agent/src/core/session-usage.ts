export interface SessionTotals {
  input: number;
  output: number;
  cacheRead: number;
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

/** Sum assistant-message token usage across session entries. */
export function sessionTotals(entries: readonly unknown[]): SessionTotals | undefined {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let seen = false;
  for (const entry of entries) {
    const message = assistantUsageMessage(entry);
    if (message === undefined) continue;
    const usage = message.usage;
    if (typeof usage["input"] === "number") input += usage["input"];
    if (typeof usage["output"] === "number") output += usage["output"];
    if (typeof usage["cacheRead"] === "number") cacheRead += usage["cacheRead"];
    if (typeof usage["cacheWrite"] === "number") cacheWrite += usage["cacheWrite"];
    seen = true;
  }
  return seen ? { input, output, cacheRead, cacheWrite } : undefined;
}

/** Cached-read tokens as a percentage of all input-side tokens. */
export function cacheHitPercent(totals: SessionTotals | undefined): number | undefined {
  if (totals === undefined) return undefined;
  const inputSide = totals.input + totals.cacheRead + totals.cacheWrite;
  if (inputSide <= 0) return undefined;
  return (totals.cacheRead / inputSide) * 100;
}

/** Main-agent session cost counting only API-billed turns. */
export function sessionCost(
  entries: readonly unknown[],
  isOAuth: (provider: string, modelId: string) => boolean,
): number | undefined {
  let cost = 0;
  let seen = false;
  for (const entry of entries) {
    const message = assistantUsageMessage(entry);
    if (message === undefined) continue;
    seen = true;
    const provider = message.record["provider"];
    const model = message.record["model"];
    if (typeof provider === "string" && typeof model === "string" && isOAuth(provider, model)) {
      continue;
    }
    const usageCost = message.usage["cost"];
    if (typeof usageCost === "object" && usageCost !== null) {
      const total = (usageCost as Record<string, unknown>)["total"];
      if (typeof total === "number") cost += total;
    }
  }
  return seen ? cost : undefined;
}

/** One status-surface fold over session entries. */
export interface SessionFold {
  readonly totals: SessionTotals | undefined;
  readonly cost: number | undefined;
  readonly activeGoal: string | undefined;
  readonly activeAgent: string | undefined;
  readonly subagentTps: number | undefined;
  readonly bypass: boolean;
  readonly ultracode: boolean;
}

const SUBAGENT_STALE_MS = 30_000;
const SUBAGENT_TPS_WINDOW_SECONDS = 10;

interface SessionWalk extends Omit<SessionFold, "subagentTps"> {
  readonly subagentUsage: Record<string, unknown> | undefined;
}

function customData(
  entry: unknown,
): { readonly type: unknown; readonly data: Record<string, unknown> | undefined } | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const record = entry as Record<string, unknown>;
  if (record["type"] !== "custom") return undefined;
  const value = record["data"];
  return {
    type: record["customType"],
    data:
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined,
  };
}

function activeGoal(data: Record<string, unknown> | undefined): string | undefined {
  const goal = data?.["goal"];
  if (typeof goal !== "object" || goal === null || !("text" in goal)) return undefined;
  return String((goal as { readonly text: unknown }).text);
}

/** Read the latest persisted goal without paying for the rest of the session fold. */
export function readActiveGoal(entries: readonly unknown[]): string | undefined {
  let goalData: Record<string, unknown> | undefined;
  for (const entry of entries) {
    const custom = customData(entry);
    if (custom?.type === "sypi.goal") goalData = custom.data;
  }
  return activeGoal(goalData);
}

function activeAgent(data: Record<string, unknown> | undefined): string | undefined {
  const name = data?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
}

function subagentTps(data: Record<string, unknown> | undefined, now: number): number | undefined {
  if (data === undefined) return undefined;
  const observedAt = data["at"];
  if (typeof observedAt === "number" && now - observedAt > SUBAGENT_STALE_MS) return undefined;
  const tokens = data["tokensLast10s"];
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  const active = data["active"];
  if (typeof active === "number" && active <= 0) return undefined;
  return tokens / SUBAGENT_TPS_WINDOW_SECONDS;
}

function recordedCost(
  data: Record<string, unknown> | undefined,
  field: string,
): number | undefined {
  const value = data?.[field];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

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
  let completedSubagentCost = 0;
  let subagentCostSeen = false;
  let goalData: Record<string, unknown> | undefined;
  let agentData: Record<string, unknown> | undefined;
  let usageData: Record<string, unknown> | undefined;
  let bypassData: Record<string, unknown> | undefined;
  let ultracodeData: Record<string, unknown> | undefined;

  for (const entry of entries) {
    const assistant = assistantUsageMessage(entry);
    if (assistant !== undefined) {
      const usage = assistant.usage;
      if (typeof usage["input"] === "number") input += usage["input"];
      if (typeof usage["output"] === "number") output += usage["output"];
      if (typeof usage["cacheRead"] === "number") cacheRead += usage["cacheRead"];
      if (typeof usage["cacheWrite"] === "number") cacheWrite += usage["cacheWrite"];
      totalsSeen = true;
      costSeen = true;
      const provider = assistant.record["provider"];
      const model = assistant.record["model"];
      if (
        !(typeof provider === "string" && typeof model === "string" && isOAuth(provider, model))
      ) {
        const usageCost = usage["cost"];
        if (typeof usageCost === "object" && usageCost !== null) {
          const total = (usageCost as Record<string, unknown>)["total"];
          if (typeof total === "number") cost += total;
        }
      }
      continue;
    }
    const custom = customData(entry);
    if (custom === undefined) continue;
    switch (custom.type) {
      case "sypi.goal":
        goalData = custom.data;
        break;
      case "sypi.subagents.active":
        agentData = custom.data;
        break;
      case "sypi.subagents.usage":
        usageData = custom.data;
        break;
      case "sypi.subagents.complete": {
        const completionCost = recordedCost(custom.data, "costUsd");
        if (completionCost !== undefined) {
          completedSubagentCost += completionCost;
          subagentCostSeen = true;
        }
        break;
      }
      // `sypi.fuckit` is the pre-rename name: sessions recorded before it
      // still replay through this fold, so both spellings stay readable.
      case "sypi.bypass":
      case "sypi.fuckit":
        bypassData = custom.data;
        break;
      case "sypi.ultracode":
        ultracodeData = custom.data;
        break;
      default:
        break;
    }
  }

  const activeSubagentCost = recordedCost(usageData, "activeCostUsd");

  return {
    totals: totalsSeen ? { input, output, cacheRead, cacheWrite } : undefined,
    cost:
      costSeen || subagentCostSeen || activeSubagentCost !== undefined
        ? cost + completedSubagentCost + (activeSubagentCost ?? 0)
        : undefined,
    activeGoal: activeGoal(goalData),
    activeAgent: activeAgent(agentData),
    bypass: bypassData?.["bypass"] === true,
    ultracode: ultracodeData?.["on"] === true,
    subagentUsage: usageData,
  };
}

/** Pure single-pass status projection over session entries. */
export function foldSessionUsage(
  entries: readonly unknown[],
  now: number,
  isOAuth: (provider: string, modelId: string) => boolean,
): SessionFold {
  const walk = walkSession(entries, isOAuth);
  return { ...walk, subagentTps: subagentTps(walk.subagentUsage, now) };
}

export interface SessionFoldReader {
  read(
    entries: readonly unknown[],
    now: number,
    isOAuth: (provider: string, modelId: string) => boolean,
  ): SessionFold;
}

/** Memoize transcript-independent work while deriving heartbeat freshness on each read. */
export function createSessionFold(): SessionFoldReader {
  let cachedEntries: readonly unknown[] | undefined;
  let cachedLength = -1;
  let cachedWalk: SessionWalk | undefined;
  return {
    read(entries, now, isOAuth): SessionFold {
      if (
        cachedWalk === undefined ||
        entries !== cachedEntries ||
        entries.length !== cachedLength
      ) {
        cachedWalk = walkSession(entries, isOAuth);
        cachedEntries = entries;
        cachedLength = entries.length;
      }
      return { ...cachedWalk, subagentTps: subagentTps(cachedWalk.subagentUsage, now) };
    },
  };
}

export interface TpsSample {
  readonly at: number;
  readonly output: number;
}

export const TPS_WINDOW_MS = 10_000;

function messageOutputTokens(message: unknown): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const usage = (message as Record<string, unknown>)["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  return typeof output === "number" ? output : undefined;
}

export interface TpsTracker {
  sample(message: unknown, now: number): void;
  rate(now: number): number | undefined;
  reset(): void;
}

/** Sliding live-output rate whose value decays when streaming pauses. */
export function createTpsTracker(windowMs: number = TPS_WINDOW_MS): TpsTracker {
  let samples: TpsSample[] = [];
  const prune = (now: number): void => {
    const cutoff = now - windowMs;
    let start = 0;
    while (start < samples.length && (samples[start]?.at ?? cutoff) < cutoff) start += 1;
    if (start > 0) samples = samples.slice(start);
  };
  return {
    sample(message, now): void {
      const output = messageOutputTokens(message);
      if (output === undefined) return;
      const last = samples.at(-1);
      if (last !== undefined && output < last.output) samples = [];
      samples.push({ at: now, output });
      prune(now);
    },
    rate(now): number | undefined {
      prune(now);
      const first = samples[0];
      const last = samples.at(-1);
      if (first === undefined || last === undefined || first === last) return undefined;
      const seconds = (Math.max(now, last.at) - first.at) / 1_000;
      return seconds <= 0 ? undefined : (last.output - first.output) / seconds;
    },
    reset(): void {
      samples = [];
    },
  };
}
