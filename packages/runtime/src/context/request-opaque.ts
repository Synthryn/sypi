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
import {
  imageKey,
  type ImageDelivery,
  type PartFormat,
  type PromptImage,
} from "../sessions/image-parts.ts";
import { PROVIDER_IDS, isChatCompletionsProviderId } from "./request-provider-ids.ts";

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/**
 * Reasoning items and thinking blocks (with their signatures and encrypted content) only mean
 * something to the model that wrote them; another provider rejects them, so a reply is judged by what remains.
 */
const withoutReasoning = (opaque: ControlValue, types: readonly string[]): ControlValue =>
  Array.isArray(opaque)
    ? opaque.filter(
        (item) =>
          !(isObject(item) && typeof item["type"] === "string" && types.includes(item["type"])),
      )
    : opaque;

function responsesPlaintext(raw: ControlValue): string | undefined {
  const opaque = withoutReasoning(raw, ["reasoning"]);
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

function messagesPlaintext(raw: ControlValue): string | undefined {
  const opaque = withoutReasoning(raw, ["thinking", "redacted_thinking"]);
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

/** What a tool result says in place of an image the provider cannot be given. */
export const TOOL_IMAGE_NOT_SENT = "not sent: this provider cannot receive images in tool results";
const TOOL_IMAGE_WITHHELD = "not sent: this profile withholds images (context.imageInput)";
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

/** The images a `read` returned: an image file, or the page images of a PDF. */
function toolImages(record: ConversationRecord): PromptImage[] {
  const content = record.content;
  if (!isObject(content)) return [];
  const { operation, path } = content;
  const items =
    operation === "read-image"
      ? [content]
      : operation === "read-pdf" && Array.isArray(content["images"])
        ? content["images"]
        : [];
  return items.flatMap((item, index) => {
    if (!isObject(item)) return [];
    const { mimeType, data } = item;
    return typeof path === "string" &&
      typeof mimeType === "string" &&
      /^image\/(?:png|jpeg|webp)$/u.test(mimeType) &&
      typeof data === "string" &&
      BASE64.test(data)
      ? [
          {
            name:
              operation === "read-pdf"
                ? `${path} page ${typeof item["page"] === "number" ? item["page"] : index + 1}`
                : path,
            mimeType,
            data,
          },
        ]
      : [];
  });
}

/** The record's content as the provider is told it: an image's bytes become a note about where they went. */
function contentWithoutImage(record: ConversationRecord, image: string): ControlValue {
  if (toolImages(record).length === 0 || !isObject(record.content)) return record.content;
  if (record.content["operation"] === "read-pdf") {
    const images = (record.content["images"] as readonly Record<string, unknown>[]).map(
      ({ data: _data, ...rest }) => rest,
    );
    return { ...record.content, images, image } as ControlValue;
  }
  const { data: _data, ...rest } = record.content;
  return { ...rest, image };
}

/** A tool result as a Gemini `functionResponse.response`, which cannot carry an image. */
export const toolResponse = (record: ConversationRecord): ControlValue =>
  contentWithoutImage(record, TOOL_IMAGE_NOT_SENT);

/**
 * A tool result as provider content: the text of the record, followed by the image a read returned
 * when the profile lets images through. `format` is the dialect's part shape.
 */
export function toolResultContent(
  record: ConversationRecord,
  format: PartFormat,
  images: ImageDelivery | undefined,
): string | ControlValue[] {
  const attached = toolImages(record);
  if (attached.length === 0) return encodedToolResult(record);
  if (images?.withhold === true) return encodedToolResult(record, TOOL_IMAGE_WITHHELD);
  return [
    format.text(encodedToolResult(record, "attached below")),
    ...attached.map((image) => format.image(image, images?.files?.get(imageKey(image)))),
  ];
}

export function encodedToolResult(record: ConversationRecord, image = TOOL_IMAGE_NOT_SENT): string {
  let output: string | undefined;
  try {
    output = JSON.stringify(contentWithoutImage(record, image));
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
