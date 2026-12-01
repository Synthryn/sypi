import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import { isObject } from "./chat-completions-options.ts";
import { isSimpleChatService } from "./simple-services.ts";
import type {
  ChatCompletionsError,
  ChatCompletionsResult,
  ChatCompletionsToolCall,
  PinnedSelection,
  ResultBase,
} from "./chat-completions.ts";
import { type StreamState, partialText } from "./chat-completions-protocol.ts";

export function providerError(
  value: ControlValue | undefined,
): Extract<ChatCompletionsError, { kind: "provider" }> {
  const error = isObject(value) ? value : undefined;
  const code = error?.["code"];
  const message = error?.["message"];
  return {
    kind: "provider",
    ...(typeof code === "string" && code.length <= 256 ? { code } : {}),
    ...(typeof message === "string" && message.length <= 4096 ? { message } : {}),
  };
}

export function base(
  selection: PinnedSelection,
  state: StreamState,
  toolCalls: readonly ChatCompletionsToolCall[] = [],
): ResultBase {
  return {
    provider:
      state.options.service === "stepfun"
        ? "stepfun-chat-completions"
        : state.options.service === "gmi-cloud"
          ? "gmi-cloud-chat-completions"
          : state.options.service === "deepseek"
            ? "deepseek-chat-completions"
            : state.options.service === "siliconflow-cn"
              ? "siliconflow-cn-chat-completions"
              : state.options.service === "mistral"
                ? "mistral-chat-completions"
                : state.options.service === "nvidia"
                  ? "nvidia-chat-completions"
                  : state.options.service === "deepinfra"
                    ? "deepinfra-chat-completions"
                    : state.options.service === "together"
                      ? "together-chat-completions"
                      : state.options.service === "cerebras"
                        ? "cerebras-chat-completions"
                        : state.options.service === "groq"
                          ? "groq-chat-completions"
                          : state.options.service === "fireworks"
                            ? "fireworks-chat-completions"
                            : state.options.service === "openrouter"
                              ? "openrouter-chat-completions"
                              : state.options.service === "venice"
                                ? "venice-chat-completions"
                                : state.options.service === "coreweave"
                                  ? "coreweave-chat-completions"
                                  : state.options.service === "novita"
                                    ? "novita-chat-completions"
                                    : state.options.service === "moonshot"
                                      ? "moonshot-chat-completions"
                                      : state.options.service === "local"
                                        ? "local-chat-completions"
                                        : isSimpleChatService(state.options.service)
                                          ? `${state.options.service}-chat-completions`
                                          : "openai-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: partialText(state),
    ...(state.hasReasoning
      ? { reasoningContent: state.reasoningParts.join("") }
      : state.hasNullReasoning
        ? { reasoningContent: null }
        : {}),
    ...(state.reasoningDetails === undefined ? {} : { reasoningDetails: state.reasoningDetails }),
    ...(state.reportedModel === undefined ? {} : { reportedModel: state.reportedModel }),
    ...(state.openrouterMetadata === undefined
      ? {}
      : { openrouterMetadata: state.openrouterMetadata }),
    ...(state.serviceTier === undefined ? {} : { serviceTier: state.serviceTier }),
    toolCalls: Object.freeze([...toolCalls]),
    usage: state.usage,
    events: Object.freeze([...state.events]),
  };
}

export function failure(
  selection: PinnedSelection,
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "incomplete" | "cancelled",
  error: ChatCompletionsError,
): ChatCompletionsResult {
  const result = base(selection, state);
  const reflects = (value: string | undefined) =>
    selection.apiKey !== "" && reflectsSelectedCredential(value, selection.apiKey);
  const reflected =
    ("reason" in error && error.reason === "credential-reflected-in-response") ||
    (error.kind === "provider" && (reflects(error.code) || reflects(error.message))) ||
    reflects(JSON.stringify({ ...result, error })) ||
    [...state.calls.values()].some(
      (call) =>
        reflects(call.id) ||
        reflects(call.nameParts.join("")) ||
        reflects(call.argumentParts.join("")),
    );
  return Object.freeze({
    provider: result.provider,
    accountId: reflects(selection.accountId) ? "" : selection.accountId,
    model: reflects(selection.model) ? "" : selection.model,
    status: reflected ? "unknown" : status,
    text: reflects(result.text) ? "" : result.text,
    ...(result.reasoningContent === null ? { reasoningContent: null } : {}),
    ...(typeof result.reasoningContent === "string" && !reflects(result.reasoningContent)
      ? { reasoningContent: result.reasoningContent }
      : {}),
    toolCalls: Object.freeze([]),
    usage: safeFailureUsage(result.usage, selection.apiKey),
    // Rejected deltas can remain in raw events without entering the checked buffers.
    events: Object.freeze([]),
    error: reflected ? { kind: "protocol", reason: "credential-reflected-in-response" } : error,
  }) as ChatCompletionsResult;
}

export function safeFailureUsage(
  usage: ControlObject | null,
  credential: string,
): ControlObject | null {
  if (
    usage === null ||
    (credential !== "" && reflectsSelectedCredential(JSON.stringify(usage), credential))
  )
    return null;
  // Other services validate object shape/equality, not the provider's arbitrary metadata graph.
  const counts: Record<string, ControlValue> = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens"]) {
    const value = usage[key];
    if (value === undefined && key === "cached_tokens") continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return null;
    counts[key] = value;
  }
  if (
    (counts["prompt_tokens"] as number) + (counts["completion_tokens"] as number) !==
      counts["total_tokens"] ||
    (typeof counts["cached_tokens"] === "number" &&
      counts["cached_tokens"] > (counts["prompt_tokens"] as number))
  )
    return null;
  for (const [objectField, fields, maximum] of [
    ["prompt_tokens_details", ["cached_tokens", "cache_write_tokens"], counts["prompt_tokens"]],
    ["completion_tokens_details", ["reasoning_tokens"], counts["completion_tokens"]],
  ] as const) {
    const source = usage[objectField];
    if (!isObject(source)) continue;
    const details: Record<string, ControlValue> = {};
    for (const field of fields) {
      const value = source[field];
      if (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        value <= (maximum as number)
      ) {
        details[field] = value;
      }
    }
    if (Object.keys(details).length > 0) counts[objectField] = Object.freeze(details);
  }
  const cost = usage["cost"];
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) counts["cost"] = cost;
  return Object.freeze(counts);
}
