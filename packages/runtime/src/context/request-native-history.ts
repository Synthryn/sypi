import { supportedOpenRouterReasoningDetails } from "../providers/_dialects/chat-completions-body.ts";
import type { ConversationRecord } from "../storage/journal.ts";
import { type ControlValue, parseControlFrame } from "../../../protocol/src/session-contract.ts";
import { userContent, imageParts, type ImageDelivery } from "../sessions/image-parts.ts";
import {
  recordText,
  contextUnavailable,
  isObject,
  sameBinding,
  containsControlCharacter,
} from "./request-records.ts";
import {
  nativeOpaque,
  encodedToolResult,
  toolResponse,
  toolResultContent,
} from "./request-opaque.ts";
import { validateMetaResponsesInput } from "../providers/_dialects/responses.ts";
import { type ChatCompletionsService } from "../providers/_dialects/chat-completions-request.ts";

const BEDROCK_TOOL_USE_ID = /^[A-Za-z0-9_.:-]{1,64}$/u;

export function responsesHistory(
  records: readonly ConversationRecord[],
  providerId: string,
  accountBindingId: string,
  meta: boolean,
  included?: (record: ConversationRecord) => void,
  images?: ImageDelivery,
): ControlValue[] {
  const input: ControlValue[] = [];
  const pendingCalls = new Set<string>();
  for (const record of records) {
    if (record.kind === "user-message") {
      input.push({
        role: "user",
        content: userContent(
          recordText(record),
          imageParts.responses,
          () => recordText(record),
          images,
        ),
      });
      included?.(record);
      continue;
    }
    if (record.kind === "assistant-message") {
      const opaque = nativeOpaque(record, providerId, accountBindingId);
      if (opaque === undefined) {
        input.push({ role: "assistant", content: recordText(record) });
        included?.(record);
        continue;
      }
      if (!Array.isArray(opaque)) throw contextUnavailable();
      for (const item of opaque) {
        if (!isObject(item)) throw contextUnavailable();
        if (item["type"] === "function_call") {
          const callId = item["call_id"];
          if (
            typeof callId !== "string" ||
            (meta && (callId.length < 1 || callId.length > 64)) ||
            pendingCalls.has(callId)
          ) {
            throw contextUnavailable();
          }
          pendingCalls.add(callId);
        }
      }
      input.push(...opaque);
      if (opaque.length > 0) included?.(record);
      continue;
    }
    const callId = record.effectId;
    if (
      !callId ||
      !sameBinding(record, providerId, accountBindingId) ||
      !pendingCalls.delete(callId)
    ) {
      throw contextUnavailable();
    }
    input.push({
      type: "function_call_output",
      call_id: callId,
      output: toolResultContent(record, imageParts.responses, images),
    });
    included?.(record);
  }
  if (pendingCalls.size > 0) throw contextUnavailable();
  if (!meta) return input;
  try {
    return validateMetaResponsesInput(input) ?? input;
  } catch {
    throw contextUnavailable();
  }
}

// A stop can close a turn without an assistant record, leaving consecutive user
// turns that Bedrock rejects. Merge them in the request projection only.
function mergeUserTurns(
  turns: ControlValue[],
  contentKey: "content" | "parts",
  userRole: string,
  toBlocks: (content: ControlValue) => ControlValue[] | undefined,
): ControlValue[] {
  const merged: ControlValue[] = [];
  for (const turn of turns) {
    const previous = merged.at(-1);
    const previousBlocks =
      isObject(previous) && previous["role"] === userRole && Object.keys(previous).length === 2
        ? toBlocks(previous[contentKey] as ControlValue)
        : undefined;
    const blocks =
      isObject(turn) && turn["role"] === userRole && Object.keys(turn).length === 2
        ? toBlocks(turn[contentKey] as ControlValue)
        : undefined;
    if (previousBlocks === undefined || blocks === undefined) {
      merged.push(turn);
      continue;
    }
    merged[merged.length - 1] = { role: userRole, [contentKey]: [...previousBlocks, ...blocks] };
  }
  return merged;
}

const arrayBlocks = (content: ControlValue): ControlValue[] | undefined =>
  Array.isArray(content) ? content : undefined;

const textOrArrayBlocks = (content: ControlValue): ControlValue[] | undefined =>
  typeof content === "string" ? [{ type: "text", text: content }] : arrayBlocks(content);

function mergeChatUserTurns(turns: ControlValue[]): ControlValue[] {
  const merged: ControlValue[] = [];
  for (const turn of turns) {
    const previous = merged.at(-1);
    if (
      isObject(previous) &&
      isObject(turn) &&
      previous["role"] === "user" &&
      turn["role"] === "user" &&
      Object.keys(previous).length === 2 &&
      Object.keys(turn).length === 2 &&
      typeof previous["content"] === "string" &&
      typeof turn["content"] === "string"
    ) {
      merged[merged.length - 1] = {
        role: "user",
        content: `${previous["content"]}\n\n${turn["content"]}`,
      };
    } else {
      merged.push(turn);
    }
  }
  return merged;
}

export function messagesHistory(
  records: readonly ConversationRecord[],
  providerId: string,
  accountBindingId: string,
  included?: (record: ConversationRecord) => void,
  images?: ImageDelivery,
): ControlValue[] {
  const messages: ControlValue[] = [];
  const pendingCalls = new Set<string>();
  for (const record of records) {
    if (record.kind === "user-message") {
      messages.push({
        role: "user",
        content: userContent(
          recordText(record),
          imageParts.messages,
          () => recordText(record),
          images,
        ),
      });
      included?.(record);
      continue;
    }
    if (record.kind === "assistant-message") {
      const opaque = nativeOpaque(record, providerId, accountBindingId);
      if (opaque === undefined) {
        messages.push({ role: "assistant", content: [{ type: "text", text: recordText(record) }] });
        included?.(record);
        continue;
      }
      if (!Array.isArray(opaque)) throw contextUnavailable();
      for (const block of opaque) {
        if (!isObject(block) || block["type"] !== "tool_use") continue;
        const callId = block["id"];
        if (typeof callId !== "string" || pendingCalls.has(callId)) throw contextUnavailable();
        pendingCalls.add(callId);
      }
      messages.push({ role: "assistant", content: opaque });
      included?.(record);
      continue;
    }
    const callId = record.effectId;
    if (
      !callId ||
      !sameBinding(record, providerId, accountBindingId) ||
      !pendingCalls.delete(callId)
    ) {
      throw contextUnavailable();
    }
    const isError = isObject(record.content) && record.content["status"] !== "completed";
    const resultBlock: ControlValue = {
      type: "tool_result",
      tool_use_id: callId,
      content: toolResultContent(record, imageParts.messages, images),
      ...(isError ? { is_error: true } : {}),
    };
    const previous = messages.at(-1);
    const previousContent =
      isObject(previous) &&
      previous["role"] === "user" &&
      Object.keys(previous).length === 2 &&
      Array.isArray(previous["content"])
        ? previous["content"]
        : undefined;
    if (
      previousContent !== undefined &&
      previousContent.length > 0 &&
      previousContent.every((block) => isObject(block) && block["type"] === "tool_result")
    ) {
      messages[messages.length - 1] = {
        role: "user",
        content: [...previousContent, resultBlock],
      };
    } else {
      messages.push({ role: "user", content: [resultBlock] });
    }
    included?.(record);
  }
  if (pendingCalls.size > 0) throw contextUnavailable();
  return mergeUserTurns(messages, "content", "user", textOrArrayBlocks);
}

export function bedrockHistory(
  records: readonly ConversationRecord[],
  providerId: string,
  accountBindingId: string,
  included?: (record: ConversationRecord) => void,
  images?: ImageDelivery,
): ControlValue[] {
  const messages: ControlValue[] = [];
  const pendingCalls = new Set<string>();
  for (const record of records) {
    if (record.kind === "user-message") {
      messages.push({
        role: "user",
        content: userContent(
          recordText(record),
          imageParts.bedrock,
          () => [{ text: recordText(record) }],
          images,
        ),
      });
      included?.(record);
      continue;
    }
    if (record.kind === "assistant-message") {
      const opaque = nativeOpaque(record, providerId, accountBindingId);
      if (opaque === undefined) {
        messages.push({ role: "assistant", content: [{ text: recordText(record) }] });
        included?.(record);
        continue;
      }
      if (!Array.isArray(opaque)) throw contextUnavailable();
      for (const block of opaque) {
        if (!isObject(block) || block["toolUse"] === undefined) continue;
        const toolUse = block["toolUse"];
        if (!isObject(toolUse)) throw contextUnavailable();
        const callId = toolUse["toolUseId"];
        const name = toolUse["name"];
        if (
          typeof callId !== "string" ||
          !BEDROCK_TOOL_USE_ID.test(callId) ||
          pendingCalls.has(callId) ||
          typeof name !== "string" ||
          !/^[A-Za-z0-9_-]{1,64}$/u.test(name) ||
          !isObject(toolUse["input"])
        ) {
          throw contextUnavailable();
        }
        pendingCalls.add(callId);
      }
      messages.push({ role: "assistant", content: opaque });
      included?.(record);
      continue;
    }
    const callId = record.effectId;
    if (
      !callId ||
      !BEDROCK_TOOL_USE_ID.test(callId) ||
      !sameBinding(record, providerId, accountBindingId) ||
      !pendingCalls.delete(callId)
    ) {
      throw contextUnavailable();
    }
    const resultContent = toolResultContent(record, imageParts.bedrock, images);
    const bedrockContent = Array.isArray(resultContent)
      ? resultContent
      : [imageParts.bedrock.text(String(resultContent))];
    const resultBlock: ControlValue = {
      toolResult: {
        toolUseId: callId,
        content: bedrockContent,
      },
    };
    const previous = messages.at(-1);
    const previousContent =
      isObject(previous) &&
      previous["role"] === "user" &&
      Object.keys(previous).length === 2 &&
      Array.isArray(previous["content"])
        ? previous["content"]
        : undefined;
    if (
      previousContent !== undefined &&
      previousContent.length > 0 &&
      previousContent.every((block) => isObject(block) && Object.hasOwn(block, "toolResult"))
    ) {
      messages[messages.length - 1] = {
        role: "user",
        content: [...previousContent, resultBlock],
      };
    } else {
      messages.push({ role: "user", content: [resultBlock] });
    }
    included?.(record);
  }
  if (pendingCalls.size > 0) throw contextUnavailable();
  return mergeUserTurns(messages, "content", "user", arrayBlocks);
}

export function generateContentHistory(
  records: readonly ConversationRecord[],
  providerId: string,
  accountBindingId: string,
  included?: (record: ConversationRecord) => void,
  images?: ImageDelivery,
): ControlValue[] {
  const contents: ControlValue[] = [];
  const pendingCalls = new Map<string, number>();
  for (const record of records) {
    if (record.kind === "user-message") {
      contents.push({
        role: "user",
        parts: userContent(
          recordText(record),
          imageParts.generateContent,
          () => [{ text: recordText(record) }],
          images,
        ),
      });
      included?.(record);
      continue;
    }
    if (record.kind === "assistant-message") {
      const opaque = nativeOpaque(record, providerId, accountBindingId);
      if (opaque === undefined) {
        contents.push({ role: "model", parts: [{ text: recordText(record) }] });
        included?.(record);
        continue;
      }
      if (!isObject(opaque) || opaque["role"] !== "model" || !Array.isArray(opaque["parts"]))
        throw contextUnavailable();
      for (const part of opaque["parts"]) {
        if (!isObject(part) || !isObject(part["functionCall"])) continue;
        const key = JSON.stringify(part);
        pendingCalls.set(key, (pendingCalls.get(key) ?? 0) + 1);
      }
      contents.push(opaque);
      included?.(record);
      continue;
    }
    const callId = record.effectId;
    const binding = record.provider;
    const part = binding?.opaque;
    const functionCall = isObject(part) ? part["functionCall"] : undefined;
    const key = part === undefined ? undefined : JSON.stringify(part);
    const pendingCount = key === undefined ? undefined : pendingCalls.get(key);
    if (
      !callId ||
      !sameBinding(record, providerId, accountBindingId) ||
      !isObject(functionCall) ||
      typeof functionCall["name"] !== "string" ||
      pendingCount === undefined
    ) {
      throw contextUnavailable();
    }
    if (key === undefined) throw contextUnavailable();
    if (pendingCount === 1) pendingCalls.delete(key);
    else pendingCalls.set(key, pendingCount - 1);
    const responsePart: ControlValue = {
      functionResponse: {
        ...(typeof functionCall["id"] === "string" ? { id: functionCall["id"] } : {}),
        name: functionCall["name"],
        response: toolResponse(record),
      },
    };
    const previous = contents.at(-1);
    const previousParts =
      isObject(previous) &&
      previous["role"] === "user" &&
      Object.keys(previous).length === 2 &&
      Array.isArray(previous["parts"])
        ? previous["parts"]
        : undefined;
    if (
      previousParts !== undefined &&
      previousParts.length > 0 &&
      previousParts.every(
        (candidate) =>
          isObject(candidate) &&
          Object.keys(candidate).length === 1 &&
          isObject(candidate["functionResponse"]),
      )
    ) {
      contents[contents.length - 1] = {
        role: "user",
        parts: [...previousParts, responsePart],
      };
    } else {
      contents.push({ role: "user", parts: [responsePart] });
    }
    included?.(record);
  }
  if (pendingCalls.size > 0) throw contextUnavailable();
  return mergeUserTurns(contents, "parts", "user", arrayBlocks);
}

export function chatCompletionsHistory(
  records: readonly ConversationRecord[],
  providerId: string,
  accountBindingId: string,
  service: ChatCompletionsService,
  included?: (record: ConversationRecord) => void,
  images?: ImageDelivery,
): ControlValue[] {
  const messages: ControlValue[] = [];
  const pendingCalls = new Set<string>();
  for (const record of records) {
    if (record.kind === "user-message") {
      messages.push({
        role: "user",
        content: userContent(recordText(record), imageParts.chat, () => recordText(record), images),
      });
      included?.(record);
      continue;
    }
    if (record.kind === "assistant-message") {
      const opaque = nativeOpaque(record, providerId, accountBindingId);
      if (opaque === undefined) {
        messages.push({ role: "assistant", content: recordText(record) });
        included?.(record);
        continue;
      }
      if (!isObject(opaque) || opaque["role"] !== "assistant") throw contextUnavailable();
      const keys = Object.keys(opaque);
      const hasToolCalls = Object.hasOwn(opaque, "tool_calls");
      const hasReasoningDetails =
        service === "openrouter" && Object.hasOwn(opaque, "reasoning_details");
      const reasoningField =
        service === "deepseek" || service === "fireworks" || service === "moonshot"
          ? "reasoning_content"
          : service === "stepfun" || service === "cerebras" || service === "groq"
            ? "reasoning"
            : undefined;
      const hasReasoning = reasoningField !== undefined && Object.hasOwn(opaque, reasoningField);
      if (
        (service === "novita" && hasToolCalls) ||
        keys.some(
          (key) =>
            key !== "role" &&
            key !== "content" &&
            key !== "tool_calls" &&
            key !== reasoningField &&
            !(service === "openrouter" && key === "reasoning_details"),
        ) ||
        keys.length !==
          2 + Number(hasToolCalls) + Number(hasReasoning) + Number(hasReasoningDetails) ||
        !Object.hasOwn(opaque, "content") ||
        (hasReasoning &&
          (reasoningField === undefined ||
            (typeof opaque[reasoningField] !== "string" &&
              !(service === "groq" && opaque[reasoningField] === null)))) ||
        (hasReasoningDetails &&
          !supportedOpenRouterReasoningDetails(opaque["reasoning_details"])) ||
        (opaque["content"] !== null && typeof opaque["content"] !== "string")
      ) {
        throw contextUnavailable();
      }
      const toolCalls = opaque["tool_calls"];
      if (toolCalls !== undefined) {
        if (!Array.isArray(toolCalls) || toolCalls.length > 128) throw contextUnavailable();
        for (const rawCall of toolCalls) {
          if (!isObject(rawCall) || rawCall["type"] !== "function") throw contextUnavailable();
          const callId = rawCall["id"];
          const fn = rawCall["function"];
          const functionArgs = isObject(fn) ? fn["arguments"] : undefined;
          if (
            Object.keys(rawCall).length !== 3 ||
            typeof callId !== "string" ||
            callId.length === 0 ||
            callId.length > 256 ||
            callId.trim() !== callId ||
            containsControlCharacter(callId) ||
            !isObject(fn) ||
            Object.keys(fn).length !== 2 ||
            typeof fn["name"] !== "string" ||
            fn["name"].length === 0 ||
            fn["name"].length > 256 ||
            fn["name"].trim() !== fn["name"] ||
            containsControlCharacter(fn["name"]) ||
            typeof functionArgs !== "string" ||
            pendingCalls.has(callId)
          ) {
            throw contextUnavailable();
          }
          let parsed: ControlValue;
          try {
            parsed = parseControlFrame(new TextEncoder().encode(`${functionArgs}\n`)).value;
          } catch {
            throw contextUnavailable();
          }
          if (!isObject(parsed)) throw contextUnavailable();
          pendingCalls.add(callId);
        }
      }
      messages.push(opaque);
      included?.(record);
      continue;
    }
    const callId = record.effectId;
    if (
      !callId ||
      !sameBinding(record, providerId, accountBindingId) ||
      !pendingCalls.delete(callId)
    ) {
      throw contextUnavailable();
    }
    messages.push({
      role: "tool",
      tool_call_id: callId,
      content: encodedToolResult(record),
    });
    included?.(record);
  }
  if (pendingCalls.size > 0) throw contextUnavailable();
  return mergeChatUserTurns(messages);
}
