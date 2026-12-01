import { ACP_PROVIDER_ID } from "../acp/frames.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  isObject,
  recordText,
  ProviderRequestContextError,
  sameBinding,
  contextUnavailable,
} from "./request-records.ts";
import type { ConversationRecord } from "../storage/journal.ts";
import { PROVIDER_IDS, isChatCompletionsProviderId } from "./request-provider-ids.ts";

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function responsesPlaintext(opaque: ControlValue): string | undefined {
  if (!Array.isArray(opaque) || opaque.length === 0) return undefined;
  let text = "";
  let sawText = false;
  for (const item of opaque) {
    if (
      !isObject(item) ||
      !hasExactKeys(item, ["id", "type", "status", "role", "content"]) ||
      typeof item["id"] !== "string" ||
      item["type"] !== "message" ||
      item["status"] !== "completed" ||
      item["role"] !== "assistant" ||
      !Array.isArray(item["content"]) ||
      item["content"].length === 0
    ) {
      return undefined;
    }
    for (const block of item["content"]) {
      if (
        !isObject(block) ||
        !Object.hasOwn(block, "type") ||
        !Object.hasOwn(block, "text") ||
        (Object.hasOwn(block, "annotations")
          ? !hasExactKeys(block, ["type", "text", "annotations"]) ||
            !Array.isArray(block["annotations"]) ||
            block["annotations"].length !== 0
          : !hasExactKeys(block, ["type", "text"])) ||
        block["type"] !== "output_text" ||
        typeof block["text"] !== "string"
      ) {
        return undefined;
      }
      text += block["text"];
      sawText = true;
    }
  }
  return sawText ? text : undefined;
}

function messagesPlaintext(opaque: ControlValue): string | undefined {
  if (!Array.isArray(opaque) || opaque.length === 0) return undefined;
  let text = "";
  for (const block of opaque) {
    if (
      !isObject(block) ||
      !hasExactKeys(block, ["type", "text"]) ||
      block["type"] !== "text" ||
      typeof block["text"] !== "string"
    ) {
      return undefined;
    }
    text += block["text"];
  }
  return text;
}

function bedrockPlaintext(opaque: ControlValue): string | undefined {
  if (!Array.isArray(opaque) || opaque.length === 0) return undefined;
  let text = "";
  for (const block of opaque) {
    if (!isObject(block) || !hasExactKeys(block, ["text"]) || typeof block["text"] !== "string") {
      return undefined;
    }
    text += block["text"];
  }
  return text;
}

function generateContentPlaintext(opaque: ControlValue): string | undefined {
  if (
    !isObject(opaque) ||
    !hasExactKeys(opaque, ["role", "parts"]) ||
    opaque["role"] !== "model" ||
    !Array.isArray(opaque["parts"]) ||
    opaque["parts"].length === 0
  ) {
    return undefined;
  }
  let text = "";
  for (const part of opaque["parts"]) {
    if (!isObject(part) || !hasExactKeys(part, ["text"]) || typeof part["text"] !== "string") {
      return undefined;
    }
    text += part["text"];
  }
  return text;
}

function chatCompletionsPlaintext(opaque: ControlValue): string | undefined {
  return isObject(opaque) &&
    hasExactKeys(opaque, ["role", "content"]) &&
    opaque["role"] === "assistant" &&
    typeof opaque["content"] === "string"
    ? opaque["content"]
    : undefined;
}

function hasVerifiedPlaintextAssistant(record: ConversationRecord): boolean {
  const binding = record.provider;
  if (record.kind !== "assistant-message" || binding?.opaque === undefined) return false;
  const opaque = binding.opaque;
  const text =
    binding.providerId === PROVIDER_IDS.responses ||
    binding.providerId === PROVIDER_IDS["xai-responses"] ||
    /^azure-responses:[a-f0-9]{64}$/u.test(binding.providerId) ||
    /^meta-responses:[a-f0-9]{64}$/u.test(binding.providerId)
      ? responsesPlaintext(opaque)
      : /^bedrock-converse:[a-f0-9]{64}$/u.test(binding.providerId)
        ? bedrockPlaintext(opaque)
        : binding.providerId === PROVIDER_IDS.messages
          ? messagesPlaintext(opaque)
          : binding.providerId === PROVIDER_IDS["generate-content"]
            ? generateContentPlaintext(opaque)
            : isChatCompletionsProviderId(binding.providerId) ||
                binding.providerId === ACP_PROVIDER_ID
              ? chatCompletionsPlaintext(opaque)
              : undefined;
  return text !== undefined && text === recordText(record);
}

export function encodedToolResult(record: ConversationRecord): string {
  let output: string | undefined;
  try {
    output = JSON.stringify(record.content);
  } catch {
    throw new ProviderRequestContextError(
      "A saved tool result cannot be serialized for the provider; start a new session rather than omitting it.",
    );
  }
  if (output === undefined) {
    throw new ProviderRequestContextError(
      "A saved tool result cannot be serialized for the provider; start a new session rather than omitting it.",
    );
  }
  return output;
}

export function nativeOpaque(
  record: ConversationRecord,
  providerId: string,
  accountBindingId: string,
): ControlValue | undefined {
  if (record.provider?.opaque === undefined) return undefined;
  if (!sameBinding(record, providerId, accountBindingId)) {
    // Cross-binding projection drops only native fields proven to be canonical plaintext.
    if (hasVerifiedPlaintextAssistant(record)) return undefined;
    throw contextUnavailable();
  }
  return record.provider.opaque;
}
