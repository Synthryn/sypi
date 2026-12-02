import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { conversationLimits } from "../storage/conversation.ts";

interface TokenObservation {
  readonly status: "known" | "estimated" | "unknown";
  readonly tokens: number | null;
  readonly source: string;
}
export interface ModelContextLimits {
  readonly contextWindow: number | null;
  readonly maxInputTokens: number | null;
  readonly maxOutputTokens: number | null;
  readonly source: string;
}
export interface ContextCapacity {
  readonly input: TokenObservation;
  readonly limits: ModelContextLimits;
  readonly outputReserve: number;
  readonly inputAllowance: number | null;
  readonly ratio: number | null;
  readonly conversation?: { readonly records: number; readonly bytes: number };
  readonly trigger:
    | "none"
    | "warning"
    | "estimated-overflow"
    | "known-overflow"
    | "conversation-record-limit"
    | "conversation-byte-limit"
    | "request-byte-limit";
}
export const UNKNOWN_MODEL_LIMITS: ModelContextLimits = Object.freeze({
  contextWindow: null,
  maxInputTokens: null,
  maxOutputTokens: null,
  source: "model limits unavailable",
});

export function modelContextLimits(value: unknown): ModelContextLimits {
  if (value === undefined) return UNKNOWN_MODEL_LIMITS;
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).toSorted().join(",") !==
      "contextWindow,maxInputTokens,maxOutputTokens,source"
  )
    throw new TypeError("invalid model context limits");
  const limits = value as ModelContextLimits;
  if (
    typeof limits.source !== "string" ||
    limits.source.length === 0 ||
    limits.source.length > 512 ||
    ![limits.contextWindow, limits.maxInputTokens, limits.maxOutputTokens].every(
      (limit) => limit === null || (Number.isSafeInteger(limit) && limit > 0),
    )
  )
    throw new TypeError("invalid model context limits");
  return Object.freeze({ ...limits });
}
/** Includes tools and instructions; local estimate, not a provider count or invoice. */
export function estimateRequestTokensFromBytes(
  bytes: number,
): TokenObservation & { readonly tokens: number } {
  return {
    status: "estimated",
    tokens: Math.ceil(bytes / 3),
    source: "local UTF-8 bytes / 3; media and provider framing approximate",
  };
}
export function estimateRequestTokens(body: ControlObject): TokenObservation {
  return estimateRequestTokensFromBytes(Buffer.byteLength(JSON.stringify(body)));
}
export function assessContextCapacity(input: {
  readonly observation: TokenObservation;
  readonly limits: ModelContextLimits;
  readonly outputReserve: number;
  readonly warningThreshold: number;
  /** Estimated input tokens that warn whatever the allowance; 0 uses `warningThreshold`. */
  readonly thresholdTokens?: number;
  /** The serialized request body against its largest allowed size; no limit when `limit` is 0. */
  readonly requestBytes?: { readonly bytes: number; readonly limit: number };
  readonly conversation?: ContextCapacity["conversation"];
}): ContextCapacity {
  const { observation, limits, outputReserve, warningThreshold } = input;
  if (
    !Number.isSafeInteger(outputReserve) ||
    outputReserve < 0 ||
    !Number.isFinite(warningThreshold) ||
    warningThreshold <= 0 ||
    warningThreshold > 100 ||
    ![limits.contextWindow, limits.maxInputTokens, limits.maxOutputTokens].every(
      (value) => value === null || (Number.isSafeInteger(value) && value > 0),
    ) ||
    (observation.status === "unknown"
      ? observation.tokens !== null
      : observation.tokens === null ||
        !Number.isSafeInteger(observation.tokens) ||
        observation.tokens < 0)
  )
    throw new TypeError("invalid context capacity evidence");
  if (
    input.conversation &&
    ![input.conversation.records, input.conversation.bytes].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    throw new TypeError("invalid conversation capacity evidence");
  const thresholdTokens = input.thresholdTokens ?? 0;
  if (
    !Number.isSafeInteger(thresholdTokens) ||
    thresholdTokens < 0 ||
    (input.requestBytes &&
      ![input.requestBytes.bytes, input.requestBytes.limit].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ))
  )
    throw new TypeError("invalid context capacity evidence");
  const combined = limits.contextWindow === null ? null : limits.contextWindow - outputReserve;
  const allowance =
    combined === null
      ? limits.maxInputTokens
      : limits.maxInputTokens === null
        ? combined
        : Math.min(combined, limits.maxInputTokens);
  const invalidReserve = limits.maxOutputTokens !== null && outputReserve > limits.maxOutputTokens;
  const ratio =
    allowance !== null && allowance > 0 && observation.tokens !== null
      ? observation.tokens / allowance
      : null;
  const warnAt =
    thresholdTokens > 0
      ? thresholdTokens
      : allowance === null
        ? null
        : (allowance * warningThreshold) / 100;
  const trigger =
    input.conversation && input.conversation.records >= conversationLimits.maxCutRecords
      ? "conversation-record-limit"
      : input.conversation && input.conversation.bytes >= conversationLimits.maxCutBytes
        ? "conversation-byte-limit"
        : input.requestBytes &&
            input.requestBytes.limit > 0 &&
            input.requestBytes.bytes > input.requestBytes.limit
          ? "request-byte-limit"
          : invalidReserve || (allowance !== null && allowance <= 0)
            ? "known-overflow"
            : observation.tokens === null
              ? "none"
              : allowance !== null && observation.tokens > allowance
                ? observation.status === "known"
                  ? "known-overflow"
                  : "estimated-overflow"
                : warnAt !== null && observation.tokens >= warnAt
                  ? "warning"
                  : "none";
  return Object.freeze({
    input: Object.freeze({ ...observation }),
    limits: Object.freeze({ ...limits }),
    outputReserve,
    inputAllowance: allowance,
    ratio,
    trigger,
    ...(input.conversation ? { conversation: Object.freeze({ ...input.conversation }) } : {}),
  });
}
