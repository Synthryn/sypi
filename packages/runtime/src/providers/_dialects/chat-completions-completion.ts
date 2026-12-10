import {
  parseControlFrame,
  type ControlObject,
} from "../../../../protocol/src/session-contract.ts";
import { reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import { MAX_TOOL_CALLS } from "./chat-completions-request.ts";
import { isObject, object } from "./chat-completions-options.ts";
import { supportedOpenRouterReasoningDetails } from "./chat-completions-body.ts";
import {
  ChatCompletionsProtocolError,
  MAX_COMPLETION_JSON_BYTES,
  MAX_TEXT_BYTES,
  type StreamState,
  bytes,
  freezeTree,
  hasUnsupportedFields,
  protocolError,
  requiredText,
} from "./chat-completions-protocol.ts";
import type { ChatCompletionsResult } from "./chat-completions.ts";
import {
  appendReasoningDelta,
  appendToolDelta,
  cancelBody,
  failureBase,
  finish,
  reflectsCompletedCredential,
  updateUsage,
} from "./chat-completions-stream.ts";

function processCompletionJson(state: StreamState, raw: string): ChatCompletionsResult {
  const reflectedRaw =
    state.selection.apiKey !== "" && reflectsSelectedCredential(raw, state.selection.apiKey);
  let payload: ControlObject;
  try {
    const decoded: unknown = JSON.parse(raw);
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) {
      protocolError("completion-json-not-object");
    }
    // JSON.parse proves raw CR/LF are only whitespace; the strict parser also rejects duplicate keys.
    const normalized = parseControlFrame(
      new TextEncoder().encode(`${raw.replace(/[\r\n]/gu, "")}\n`),
    ).value;
    if (!isObject(normalized)) protocolError("completion-json-not-object");
    payload = normalized;
  } catch (error) {
    if (error instanceof ChatCompletionsProtocolError) throw error;
    protocolError("malformed-completion-json");
  }
  const normalizedJson = JSON.stringify(payload);
  if (normalizedJson === undefined) protocolError("malformed-completion-json");
  state.events.push(
    freezeTree({
      type: "completion-json",
      sseEvent: null,
      id: null,
      data: raw,
      raw,
      payload,
    }),
  );

  if (
    hasUnsupportedFields(payload, [
      "id",
      "object",
      "created",
      "model",
      "choices",
      "usage",
      "system_fingerprint",
      ...(state.options.service === "openrouter"
        ? ["openrouter_metadata", "service_tier", "provider"]
        : []),
      ...(state.options.service === "venice"
        ? ["cost", "prompt_logprobs", "venice_parameters"]
        : []),
    ])
  ) {
    protocolError("unsupported-completion-field");
  }
  if (
    state.options.service === "venice" &&
    ((Object.hasOwn(payload, "cost") && !isObject(payload["cost"])) ||
      (Object.hasOwn(payload, "venice_parameters") && !isObject(payload["venice_parameters"])))
  ) {
    protocolError("malformed-venice-metadata");
  }
  if (payload["object"] !== "chat.completion") protocolError("unexpected-completion-object");
  state.completionId = requiredText(payload["id"], "malformed-completion-id");
  const reportedModel = requiredText(payload["model"], "malformed-completion-model");
  if (state.options.service === "openrouter") state.reportedModel = reportedModel;
  const created = payload["created"];
  if (typeof created !== "number" || !Number.isSafeInteger(created) || created < 0) {
    protocolError("malformed-completion-created");
  }
  if (Object.hasOwn(payload, "system_fingerprint")) {
    const fingerprint = payload["system_fingerprint"];
    if (
      (typeof fingerprint !== "string" || fingerprint.length > 256) &&
      !(state.options.service === "openrouter" && fingerprint === null)
    ) {
      protocolError("malformed-system-fingerprint");
    }
  }
  if (Object.hasOwn(payload, "openrouter_metadata")) {
    if (state.options.service !== "openrouter" || !isObject(payload["openrouter_metadata"])) {
      protocolError("malformed-openrouter-metadata");
    }
    state.openrouterMetadata = freezeTree(payload["openrouter_metadata"]);
  }
  if (Object.hasOwn(payload, "service_tier")) {
    const serviceTier = payload["service_tier"];
    if (
      state.options.service !== "openrouter" ||
      (serviceTier !== null && (typeof serviceTier !== "string" || serviceTier.length > 256))
    ) {
      protocolError("malformed-service-tier");
    }
    state.serviceTier = serviceTier;
  }
  if (Object.hasOwn(payload, "usage") && !isObject(payload["usage"])) {
    protocolError("malformed-usage");
  }
  updateUsage(state, payload["usage"]);

  const choices = payload["choices"];
  if (!Array.isArray(choices) || choices.length !== 1) {
    protocolError("unsupported-choice-count");
  }
  const choice = object(choices[0]);
  if (
    !choice ||
    hasUnsupportedFields(choice, [
      "index",
      "message",
      "finish_reason",
      "logprobs",
      ...(state.options.service === "openrouter" ? ["native_finish_reason"] : []),
      ...(state.options.service === "venice" ? ["stop_reason"] : []),
    ]) ||
    choice["index"] !== 0
  ) {
    protocolError("unsupported-choice-field");
  }
  if (
    state.options.service === "venice" &&
    Object.hasOwn(choice, "stop_reason") &&
    choice["stop_reason"] !== null &&
    (typeof choice["stop_reason"] !== "string" || choice["stop_reason"].length > 256)
  ) {
    protocolError("malformed-stop-reason");
  }
  if (choice["logprobs"] !== undefined && choice["logprobs"] !== null) {
    protocolError("unsupported-logprobs");
  }
  const message = object(choice["message"]);
  if (
    !message ||
    hasUnsupportedFields(message, [
      "role",
      "content",
      "tool_calls",
      ...(state.options.service === "moonshot" ? ["reasoning_content"] : []),
      ...(state.options.service === "venice" ? ["reasoning_content"] : []),
      ...(state.options.service === "openrouter"
        ? ["reasoning_details", "reasoning", "refusal", "annotations"]
        : []),
    ]) ||
    message["role"] !== "assistant" ||
    !Object.hasOwn(message, "content") ||
    (state.options.service === "moonshot"
      ? typeof message["content"] !== "string"
      : message["content"] !== null && typeof message["content"] !== "string")
  ) {
    protocolError("unsupported-completion-message");
  }
  if (
    state.options.service === "venice" &&
    Object.hasOwn(message, "reasoning_content") &&
    message["reasoning_content"] !== null
  ) {
    protocolError("unsupported-reasoning-content");
  }
  if (state.options.service === "moonshot" && Object.hasOwn(message, "reasoning_content")) {
    appendReasoningDelta(state, message["reasoning_content"]);
  }
  const content = message["content"];
  if (typeof content === "string") {
    state.textBytes = bytes(content);
    if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
    state.textParts.push(content);
  }
  // Preserve validated safe companions without publishing progress or assembling tools.
  if (reflectedRaw || reflectsCompletedCredential(payload, state.selection.apiKey)) {
    protocolError("credential-reflected-in-response");
  }
  const toolCalls = message["tool_calls"];
  if (state.options.service === "novita" && toolCalls !== undefined) {
    protocolError("unsupported-tool-call-output");
  }
  if (Object.hasOwn(message, "reasoning_details")) {
    if (
      state.options.service !== "openrouter" ||
      !supportedOpenRouterReasoningDetails(message["reasoning_details"])
    ) {
      protocolError("unsupported-reasoning-details");
    }
    state.reasoningDetails = freezeTree(message["reasoning_details"]);
  }
  const reasoningText = message["reasoning"];
  if (
    (reasoningText !== undefined && reasoningText !== null && typeof reasoningText !== "string") ||
    (message["refusal"] !== undefined && message["refusal"] !== null) ||
    (message["annotations"] !== undefined && !Array.isArray(message["annotations"]))
  ) {
    protocolError("unsupported-completion-message");
  }
  // The router's readable summary of the model's thinking; replay rides on `reasoning_details`.
  if (
    state.options.service === "openrouter" &&
    typeof reasoningText === "string" &&
    reasoningText !== ""
  ) {
    state.reasoningBytes = bytes(reasoningText);
    if (state.reasoningBytes > MAX_TEXT_BYTES) protocolError("reasoning-content-limit-exceeded");
    state.reasoningParts.push(reasoningText);
    state.hasReasoning = true;
  }
  if (toolCalls !== undefined) {
    if (!Array.isArray(toolCalls) || toolCalls.length > MAX_TOOL_CALLS) {
      protocolError("malformed-tool-calls");
    }
    for (const [index, rawCall] of toolCalls.entries()) {
      const call = object(rawCall);
      if (
        !call ||
        !["id", "type", "function"].every((key) => Object.hasOwn(call, key)) ||
        hasUnsupportedFields(call, [
          "id",
          "type",
          "function",
          ...(state.options.service === "openrouter" ? ["index"] : []),
        ]) ||
        (Object.hasOwn(call, "index") && call["index"] !== index) ||
        call["type"] !== "function"
      ) {
        protocolError("malformed-tool-call");
      }
      appendToolDelta(state, { ...call, index }, new Set());
    }
  }
  const reason = choice["finish_reason"];
  if (typeof reason !== "string") protocolError("malformed-finish-reason");
  state.finishReason = reason;
  return finish(state);
}

export async function readCompletionJson(
  response: Response,
  state: StreamState,
  signal: AbortSignal | undefined,
): Promise<ChatCompletionsResult> {
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    await cancelBody(response);
    return failureBase(state.selection, state, "unknown", {
      kind: "protocol",
      reason: "unexpected-content-type",
    });
  }
  if (!response.body) {
    return failureBase(state.selection, state, "unknown", {
      kind: "protocol",
      reason: "missing-response-body",
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const parts: string[] = [];
  let receivedBytes = 0;
  let ended = false;
  try {
    while (true) {
      if (signal?.aborted) {
        return failureBase(state.selection, state, "unknown", {
          kind: "cancelled",
          phase: "stream",
        });
      }
      const next = await reader.read();
      if (next.done) {
        ended = true;
        try {
          parts.push(decoder.decode());
        } catch {
          protocolError("invalid-completion-utf8");
        }
        return processCompletionJson(state, parts.join(""));
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_COMPLETION_JSON_BYTES) {
        protocolError("completion-json-limit-exceeded");
      }
      try {
        parts.push(decoder.decode(next.value, { stream: true }));
      } catch {
        protocolError("invalid-completion-utf8");
      }
    }
  } catch (error) {
    if (error instanceof ChatCompletionsProtocolError) {
      return failureBase(state.selection, state, "unknown", {
        kind: "protocol",
        reason: error.reason,
      });
    }
    return failureBase(state.selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
