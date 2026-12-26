import { isRecord } from "../../../protocol/src/value-guards.ts";
import type { Journal, JournalScope, EffectOutcome } from "../storage/journal.ts";

export type ClientTurnUsageCall = (
  | {
      readonly request: number;
      readonly provider: "responses";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedInputTokens: number | null;
      readonly reasoningOutputTokens: number | null;
      readonly cacheWritePromptTokens?: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "messages";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly cacheCreationInputTokens: number | null;
      readonly cacheReadInputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "generate-content";
      readonly promptTokens: number | null;
      readonly candidateTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedContentTokens: number | null;
      readonly thoughtTokens: number | null;
      readonly toolUsePromptTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "bedrock-converse";
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly totalTokens: number | null;
      readonly cacheReadInputTokens: number | null;
      readonly cacheWriteInputTokens: number | null;
    }
  | {
      readonly request: number;
      readonly provider: "chat-completions";
      readonly promptTokens: number | null;
      readonly completionTokens: number | null;
      readonly totalTokens: number | null;
      readonly cachedPromptTokens: number | null;
      readonly reasoningTokens: number | null;
      readonly cacheWritePromptTokens?: number | null;
    }
) & {
  readonly costUsd?: number | null;
  /** What the request costs at listed prices, when the provider states none and bills per token. */
  readonly estimatedCostUsd?: number;
  /** Wall-clock finish of the provider call, epoch ms; absent on receipts saved before it was recorded. */
  readonly finishedAtMs?: number;
  /** When the request was sent, epoch ms; absent where the caller did not time it. */
  readonly startedAtMs?: number;
  /** When the first answer text arrived, epoch ms; absent when none streamed in. */
  readonly firstTokenAtMs?: number;
};

export interface RequestTiming {
  readonly startedAtMs: number;
  readonly firstTokenAtMs?: number;
}

const TIMING_KEYS = ["finishedAtMs", "startedAtMs", "firstTokenAtMs"] as const;

type UsageSource = {
  readonly provider?: unknown;
  readonly usage?: unknown;
  readonly usageMetadata?: unknown;
};
function reportedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function reportedField(usage: unknown, field: string): number | null {
  return isRecord(usage) ? reportedCount(usage[field]) : null;
}

function reportedNestedField(usage: unknown, objectField: string, field: string): number | null {
  return isRecord(usage) && isRecord(usage[objectField])
    ? reportedCount(usage[objectField][field])
    : null;
}

/** OpenAI-shaped cache writes; absent where the service does not report them. */
function writtenTokens(usage: unknown, details: string) {
  return isRecord(usage) &&
    isRecord(usage[details]) &&
    Object.hasOwn(usage[details], "cache_write_tokens")
    ? { cacheWritePromptTokens: reportedNestedField(usage, details, "cache_write_tokens") }
    : {};
}

export function responsesUsageCalls(
  results: readonly UsageSource[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "responses" as const,
        inputTokens: reportedField(usage, "input_tokens"),
        outputTokens: reportedField(usage, "output_tokens"),
        totalTokens: reportedField(usage, "total_tokens"),
        cachedInputTokens: reportedNestedField(usage, "input_tokens_details", "cached_tokens"),
        ...writtenTokens(usage, "input_tokens_details"),
        reasoningOutputTokens: reportedNestedField(
          usage,
          "output_tokens_details",
          "reasoning_tokens",
        ),
      }),
    ),
  );
}

export function messagesUsageCalls(
  results: readonly UsageSource[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "messages" as const,
        inputTokens: reportedField(usage, "input_tokens"),
        outputTokens: reportedField(usage, "output_tokens"),
        cacheCreationInputTokens: reportedField(usage, "cache_creation_input_tokens"),
        cacheReadInputTokens: reportedField(usage, "cache_read_input_tokens"),
      }),
    ),
  );
}

export function generateContentUsageCalls(
  results: readonly UsageSource[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usageMetadata }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "generate-content" as const,
        promptTokens: reportedField(usageMetadata, "promptTokenCount"),
        candidateTokens: reportedField(usageMetadata, "candidatesTokenCount"),
        totalTokens: reportedField(usageMetadata, "totalTokenCount"),
        cachedContentTokens: reportedField(usageMetadata, "cachedContentTokenCount"),
        thoughtTokens: reportedField(usageMetadata, "thoughtsTokenCount"),
        toolUsePromptTokens: reportedField(usageMetadata, "toolUsePromptTokenCount"),
      }),
    ),
  );
}

export function bedrockConverseUsageCalls(
  results: readonly UsageSource[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "bedrock-converse" as const,
        inputTokens: reportedField(usage, "inputTokens"),
        outputTokens: reportedField(usage, "outputTokens"),
        totalTokens: reportedField(usage, "totalTokens"),
        cacheReadInputTokens: reportedField(usage, "cacheReadInputTokens"),
        cacheWriteInputTokens: reportedField(usage, "cacheWriteInputTokens"),
      }),
    ),
  );
}

export function chatCompletionsUsageCalls(
  results: readonly UsageSource[],
): readonly ClientTurnUsageCall[] {
  return Object.freeze(
    results.map(({ provider, usage }, index) =>
      Object.freeze({
        request: index + 1,
        provider: "chat-completions" as const,
        promptTokens: reportedField(usage, "prompt_tokens"),
        completionTokens: reportedField(usage, "completion_tokens"),
        totalTokens: reportedField(usage, "total_tokens"),
        cachedPromptTokens:
          isRecord(usage) &&
          isRecord(usage["prompt_tokens_details"]) &&
          Object.hasOwn(usage["prompt_tokens_details"], "cached_tokens")
            ? reportedNestedField(usage, "prompt_tokens_details", "cached_tokens")
            : (reportedField(usage, "cached_tokens") ??
              reportedField(usage, "prompt_cache_hit_tokens")),
        ...writtenTokens(usage, "prompt_tokens_details"),
        ...(provider === "openrouter-chat-completions" &&
        isRecord(usage) &&
        Object.hasOwn(usage, "cost")
          ? {
              costUsd:
                typeof usage["cost"] === "number" &&
                Number.isFinite(usage["cost"]) &&
                usage["cost"] >= 0
                  ? usage["cost"]
                  : null,
            }
          : {}),
        reasoningTokens: reportedNestedField(
          usage,
          "completion_tokens_details",
          "reasoning_tokens",
        ),
      }),
    ),
  );
}

export type UsageProvider = ClientTurnUsageCall["provider"];
export interface UsageObservation {
  readonly scope: JournalScope;
  readonly effectId: string;
  readonly resultSequence: string;
  readonly call: ClientTurnUsageCall;
}
/** Raw count fields, by the runtime's names, as neutral ones; input includes cached input whatever the API's convention. */
export function neutralCounts(record: Readonly<Record<string, unknown>>) {
  const pick = (...names: string[]) => {
    for (const name of names) {
      const value = record[name];
      if (typeof value === "number") return value;
    }
    return null;
  };
  const prompt = pick("inputTokens", "promptTokens");
  // Gemini counts tool-use prompts and thoughts apart from the prompt and the answer, and bills both.
  const plain = prompt === null ? null : prompt + (pick("toolUsePromptTokens") ?? 0);
  const answer = pick("outputTokens", "completionTokens", "candidateTokens");
  // Messages-style APIs report cache reads and writes apart from the input they bill at full price.
  const apart = typeof record["cacheReadInputTokens"] === "number";
  const cacheRead = pick("cacheReadInputTokens");
  const cacheWrite = pick(
    "cacheCreationInputTokens",
    "cacheWriteInputTokens",
    "cacheWritePromptTokens",
  );
  return {
    inputTokens: apart && plain !== null ? plain + (cacheRead ?? 0) + (cacheWrite ?? 0) : plain,
    outputTokens: answer === null ? null : answer + (pick("thoughtTokens") ?? 0),
    cachedInputTokens:
      cacheRead ?? pick("cachedInputTokens", "cachedPromptTokens", "cachedContentTokens"),
    cacheWriteTokens: cacheWrite,
  };
}
/** One call's counts in provider-neutral names. */
export function neutralUsage(call: ClientTurnUsageCall) {
  return {
    provider: call.provider,
    ...neutralCounts(call),
    costUsd: typeof call.costUsd === "number" ? call.costUsd : (call.estimatedCostUsd ?? null),
    finishedAtMs: call.finishedAtMs ?? null,
  };
}
export type RecordUsage = (observation: UsageObservation) => void | Promise<void>;
export function reportedUsage(
  provider: UsageProvider,
  request: number,
  source: unknown,
): ClientTurnUsageCall {
  const value = isRecord(source) ? source : {};
  const calls =
    provider === "responses"
      ? responsesUsageCalls([value])
      : provider === "messages"
        ? messagesUsageCalls([value])
        : provider === "generate-content"
          ? generateContentUsageCalls([value])
          : provider === "bedrock-converse"
            ? bedrockConverseUsageCalls([value])
            : chatCompletionsUsageCalls([value]);
  const call = calls[0];
  if (call === undefined) throw new Error("provider usage normalization omitted its call");
  return Object.freeze({ ...call, request });
}
export function hasReportedCounts(call: ClientTurnUsageCall): boolean {
  return Object.entries(call).some(
    ([key, value]) =>
      key !== "request" &&
      key !== "provider" &&
      !(TIMING_KEYS as readonly string[]).includes(key) &&
      value !== null,
  );
}
export function parseReportedUsage(value: unknown): ClientTurnUsageCall | undefined {
  if (
    !isRecord(value) ||
    !Number.isSafeInteger(value["request"]) ||
    (value["request"] as number) < 1
  )
    return undefined;
  const provider = value["provider"];
  if (
    provider !== "responses" &&
    provider !== "messages" &&
    provider !== "generate-content" &&
    provider !== "bedrock-converse" &&
    provider !== "chat-completions"
  )
    return undefined;
  const template = reportedUsage(provider, value["request"] as number, {});
  const keys = Object.keys(template);
  if (
    (provider === "chat-completions" || provider === "responses") &&
    Object.hasOwn(value, "cacheWritePromptTokens")
  )
    keys.push("cacheWritePromptTokens");
  if (Object.hasOwn(value, "costUsd")) keys.push("costUsd");
  if (Object.hasOwn(value, "estimatedCostUsd")) keys.push("estimatedCostUsd");
  for (const key of TIMING_KEYS) if (Object.hasOwn(value, key)) keys.push(key);
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)))
    return undefined;
  if (
    keys.some(
      (key) =>
        key !== "request" &&
        key !== "provider" &&
        ((TIMING_KEYS as readonly string[]).includes(key)
          ? reportedCount(value[key]) === null
          : value[key] !== null &&
            (key === "costUsd" || key === "estimatedCostUsd"
              ? typeof value[key] !== "number" || !Number.isFinite(value[key]) || value[key] < 0
              : reportedCount(value[key]) === null)),
    )
  )
    return undefined;
  return Object.freeze({ ...value }) as unknown as ClientTurnUsageCall;
}
export async function settleProviderUsage(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly effectId: string;
  readonly outcome: EffectOutcome;
  readonly call: ClientTurnUsageCall | (() => ClientTurnUsageCall);
  readonly recordUsage?: RecordUsage;
  readonly timing?: RequestTiming;
}) {
  const receipt = await input.journal.recordResult(input.scope, input.effectId, input.outcome);
  if (receipt.created && input.recordUsage) {
    try {
      await input.recordUsage({
        scope: input.scope,
        effectId: input.effectId,
        resultSequence: receipt.sequence,
        call: Object.freeze({
          ...(typeof input.call === "function" ? input.call() : input.call),
          ...input.timing,
          finishedAtMs: Date.now(),
        }),
      });
    } catch {
      /* Usage storage failure cannot change a known provider outcome. */
    }
  }
  return receipt;
}

export interface UsageReadback {
  readonly identity: JournalScope["identity"];
  readonly profileId: string;
  readonly submissionId: string;
  readonly status: "available" | "unknown" | "unavailable";
  readonly calls: readonly UsageReadbackCall[];
}
export interface UsageReadbackCall {
  readonly purpose?: "command-review";
  readonly reviewer?: {
    readonly providerReference: string;
    readonly modelReference: string;
  } | null;
  readonly effectId: string;
  readonly resultSequence: string | null;
  readonly outcome: EffectOutcome | null;
  readonly usageStatus: UsageReadback["status"];
  readonly call: ClientTurnUsageCall;
}
function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}
function containsDisplayControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
export function parseUsageReadback(value: unknown): UsageReadback | undefined {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 5 ||
    !isRecord(value["identity"]) ||
    Object.keys(value["identity"]).length !== 3
  )
    return undefined;
  const identity = value["identity"];
  if (
    ![
      identity["runtimeId"],
      identity["historyId"],
      identity["sessionId"],
      value["profileId"],
      value["submissionId"],
    ].every(identifier)
  )
    return undefined;
  if (!Array.isArray(value["calls"]) || value["calls"].length > 256) return undefined;
  const statuses = ["available", "unknown", "unavailable"];
  if (!statuses.includes(value["status"] as string)) return undefined;
  const calls: UsageReadbackCall[] = [];
  const ids = new Set<string>();
  for (const entry of value["calls"]) {
    if (
      !isRecord(entry) ||
      Object.keys(entry).length !== (entry["purpose"] === "command-review" ? 7 : 5) ||
      !identifier(entry["effectId"]) ||
      ids.has(entry["effectId"]) ||
      !statuses.includes(entry["usageStatus"] as string)
    )
      return undefined;
    if (entry["purpose"] !== undefined) {
      const reviewer = entry["reviewer"];
      if (entry["purpose"] !== "command-review") return undefined;
      if (
        reviewer !== null &&
        (!isRecord(reviewer) ||
          Object.keys(reviewer).length !== 2 ||
          !["anthropic-messages", "openai-responses", "google-generate-content"].includes(
            reviewer["providerReference"] as string,
          ) ||
          !identifier(reviewer["modelReference"]) ||
          containsDisplayControl(reviewer["modelReference"]))
      )
        return undefined;
      if (reviewer === null && entry["usageStatus"] === "available") return undefined;
    } else if (Object.hasOwn(entry, "reviewer")) return undefined;
    if (
      entry["resultSequence"] !== null &&
      (typeof entry["resultSequence"] !== "string" ||
        !/^(?:0|[1-9]\d{0,127})$/u.test(entry["resultSequence"]))
    )
      return undefined;
    if (
      entry["outcome"] !== null &&
      !["completed", "failed", "cancelled"].includes(entry["outcome"] as string)
    )
      return undefined;
    if ((entry["outcome"] === null) !== (entry["resultSequence"] === null)) return undefined;
    const call = parseReportedUsage(entry["call"]);
    if (
      !call ||
      (entry["usageStatus"] === "available" &&
        (entry["resultSequence"] === null || !hasReportedCounts(call)))
    )
      return undefined;
    if (entry["usageStatus"] !== "available" && hasReportedCounts(call)) return undefined;
    ids.add(entry["effectId"]);
    calls.push(
      Object.freeze({
        effectId: entry["effectId"],
        resultSequence: entry["resultSequence"],
        outcome: entry["outcome"] as EffectOutcome | null,
        usageStatus: entry["usageStatus"] as UsageReadback["status"],
        call,
        ...(entry["purpose"] === "command-review"
          ? {
              purpose: "command-review" as const,
              reviewer: entry["reviewer"] as Exclude<UsageReadbackCall["reviewer"], undefined>,
            }
          : {}),
      }),
    );
  }
  const status = calls.some((call) => call.usageStatus === "unavailable")
    ? "unavailable"
    : calls.length === 0 || calls.some((call) => call.usageStatus === "unknown")
      ? "unknown"
      : "available";
  if (value["status"] !== status && !(value["status"] === "unavailable" && calls.length === 0))
    return undefined;
  return Object.freeze({
    identity: Object.freeze({
      runtimeId: identity["runtimeId"] as string,
      historyId: identity["historyId"] as string,
      sessionId: identity["sessionId"] as string,
    }),
    profileId: value["profileId"] as string,
    submissionId: value["submissionId"] as string,
    status: value["status"] as UsageReadback["status"],
    calls: Object.freeze(calls),
  });
}
