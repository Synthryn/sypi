import type { AssistantMessage } from "../types.ts";
import { isContextOverflow, isContextOverflowErrorMessage } from "./overflow.ts";

export type ProviderErrorKind =
  | "context-overflow"
  | "payload"
  | "policy"
  | "quota"
  | "auth"
  | "rate-limit"
  | "provider-internal"
  | "invalid-request"
  | "transport"
  | "incomplete-stream"
  | "unknown";

const PROVIDER_ERROR_CLASSIFICATIONS = {
  "context-overflow": { kind: "context-overflow", retryable: false },
  payload: { kind: "payload", retryable: false },
  policy: { kind: "policy", retryable: false },
  quota: { kind: "quota", retryable: false },
  auth: { kind: "auth", retryable: false },
  "rate-limit": { kind: "rate-limit", retryable: true },
  "provider-internal": { kind: "provider-internal", retryable: true },
  "invalid-request": { kind: "invalid-request", retryable: false },
  transport: { kind: "transport", retryable: true },
  "incomplete-stream": { kind: "incomplete-stream", retryable: true },
  unknown: { kind: "unknown", retryable: false },
} as const satisfies {
  [TKind in ProviderErrorKind]: { kind: TKind; retryable: boolean };
};

export type ProviderErrorClassification =
  (typeof PROVIDER_ERROR_CLASSIFICATIONS)[ProviderErrorKind];

export interface ProviderErrorInput {
  status?: number;
  message?: string;
  /** The request failed before a valid provider response was available. */
  transport?: boolean;
}

function buildProviderErrorPattern(patterns: readonly string[]): RegExp {
  return new RegExp(patterns.join("|"), "i");
}

const PAYLOAD_ERROR_PATTERN = buildProviderErrorPattern([
  "payload.?too.?large",
  "request.?entity.?too.?large",
  "content.?length.?exceeded",
  "status.?code.?413",
]);

const POLICY_ERROR_PATTERN = buildProviderErrorPattern([
  "content.?policy",
  "policy.?violation",
  "safety.?filter",
  "moderation",
  "content.?blocked",
]);

const QUOTA_ERROR_PATTERN = buildProviderErrorPattern([
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "available balance",
  "insufficient_quota",
  "out of budget",
  "quota exceeded",
  "billing",
]);

const AUTH_ERROR_PATTERN = buildProviderErrorPattern([
  "authentication.?failed",
  "unauthorized",
  "invalid.?api.?key",
  "invalid.?token",
  "access.?denied",
  "forbidden",
  "status.?code.?401",
  "status.?code.?403",
  "status.?code.?407",
]);

const RATE_LIMIT_ERROR_PATTERN = buildProviderErrorPattern([
  "rate.?limit",
  "too many requests",
  "429",
  "ResourceExhausted",
]);

const INCOMPLETE_STREAM_ERROR_PATTERN = buildProviderErrorPattern([
  "ended without",
  "stream ended before message_stop",
  "stream ended before a terminal response event",
  "http2 request did not get a response",
]);

const TRANSPORT_ERROR_PATTERN = buildProviderErrorPattern([
  "network.?error",
  "connection.?error",
  "connection.?refused",
  "connection.?lost",
  "other side closed",
  "fetch failed",
  "getaddrinfo",
  "ENOTFOUND",
  "EAI_AGAIN",
  "upstream.?connect",
  "reset before headers",
  "socket hang up",
  "socket connection was closed",
  "timed? out",
  "timeout",
  "terminated",
  "websocket.?closed",
  "websocket.?error",
]);

const PROVIDER_INTERNAL_ERROR_PATTERN = buildProviderErrorPattern([
  "overloaded",
  "500",
  "502",
  "503",
  "504",
  "524",
  "service.?unavailable",
  "server.?error",
  "internal.?error",
  "provider.?returned.?error",
  "retry delay",
  "you can retry your request",
  "try your request again",
  "please retry your request",
]);

const INVALID_REQUEST_ERROR_PATTERN = buildProviderErrorPattern([
  "bad.?request",
  "invalid.?request",
  "invalid.?argument",
  "model.?or.?endpoint.?not.?found",
  "status.?code.?400",
  "status.?code.?404",
  "status.?code.?422",
]);

function classification(kind: ProviderErrorKind): ProviderErrorClassification {
  return PROVIDER_ERROR_CLASSIFICATIONS[kind];
}

function classificationFromMessage(message: string): ProviderErrorClassification | undefined {
  if (QUOTA_ERROR_PATTERN.test(message)) return classification("quota");
  if (isContextOverflowErrorMessage(message)) return classification("context-overflow");
  if (PAYLOAD_ERROR_PATTERN.test(message)) return classification("payload");
  if (POLICY_ERROR_PATTERN.test(message)) return classification("policy");
  if (AUTH_ERROR_PATTERN.test(message)) return classification("auth");
  if (RATE_LIMIT_ERROR_PATTERN.test(message)) return classification("rate-limit");
  if (INCOMPLETE_STREAM_ERROR_PATTERN.test(message)) return classification("incomplete-stream");
  if (TRANSPORT_ERROR_PATTERN.test(message)) return classification("transport");
  if (PROVIDER_INTERNAL_ERROR_PATTERN.test(message)) return classification("provider-internal");
  if (INVALID_REQUEST_ERROR_PATTERN.test(message)) return classification("invalid-request");
  return undefined;
}

function classificationFromStatus(status: number): ProviderErrorClassification {
  if (status === 401 || status === 403 || status === 407) return classification("auth");
  if (status === 408) return classification("transport");
  if (status === 413) return classification("payload");
  if (status === 429) return classification("rate-limit");
  if (status >= 500 && status <= 599) return classification("provider-internal");
  if (status >= 400 && status <= 499) return classification("invalid-request");
  return classification("unknown");
}

/** Classifies a provider failure without exposing provider response content. */
export function classifyProviderError(input: ProviderErrorInput): ProviderErrorClassification {
  const fromMessage = input.message ? classificationFromMessage(input.message) : undefined;
  if (fromMessage) return fromMessage;
  if (typeof input.status === "number" && Number.isSafeInteger(input.status))
    return classificationFromStatus(input.status);
  return classification(input.transport ? "transport" : "unknown");
}

/** Returns a typed failure class for an assistant response, if it represents a failure. */
export function classifyAssistantProviderError(
  message: AssistantMessage,
  contextWindow?: number,
): ProviderErrorClassification | undefined {
  if (isContextOverflow(message, contextWindow)) return classification("context-overflow");
  if (message.stopReason !== "error") return undefined;
  return classifyProviderError(
    message.errorMessage === undefined ? {} : { message: message.errorMessage },
  );
}
