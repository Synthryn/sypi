import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { isAlibabaService, isSimpleChatService } from "./simple-services.ts";
import {
  type CapturedChatCompletionsOptions,
  MAX_TOOL_CALLS,
  OPENROUTER_MAX_OUTPUT_TOKENS,
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  reasoningFieldsFor,
} from "./chat-completions-request.ts";
import { boundedJson } from "./chat-completions-options.ts";
import {
  cerebrasQwenStrictTools,
  cerebrasRequestSettings,
  groqRequestSettings,
  moonshotThinkingEnabled,
  validateChatCompletionsOptionsForModel,
} from "./chat-completions-models.ts";
import { object, isObject, text } from "../_shared/wire-values.ts";

export function serializeChatCompletionsRequestBody(
  body: ControlObject,
  model: string,
  options: CapturedChatCompletionsOptions,
): string {
  if (
    body === null ||
    typeof body !== "object" ||
    (Object.getPrototypeOf(body) !== Object.prototype && Object.getPrototypeOf(body) !== null)
  ) {
    throw new TypeError("chat completions request body must be a plain object");
  }
  const keys = Reflect.ownKeys(body);
  if (
    keys.some((key) => typeof key !== "string" || (key !== "messages" && key !== "tools")) ||
    !Object.hasOwn(body, "messages")
  ) {
    throw new TypeError("chat completions supports only selected text messages and function tools");
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(body, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("chat completions request body must contain data values");
    }
  }
  const serialized = JSON.stringify(body);
  if (serialized === undefined) throw new TypeError("chat completions request body is not JSON");
  const snapshot = parseControlFrame(new TextEncoder().encode(`${serialized}\n`)).value;
  const fields = object(snapshot);
  if (!fields || !Array.isArray(fields["messages"]) || fields["messages"].length === 0) {
    throw new TypeError("chat completions request requires messages");
  }
  const selectedModel = text(model, "model");
  if (!fields["messages"].every((message) => supportedMessage(message, options, selectedModel))) {
    throw new TypeError("chat completions supports only text messages and function-tool history");
  }
  const tools = fields["tools"];
  if (options.service === "novita" && tools !== undefined) {
    throw new TypeError("Novita text-only requests do not support function tools");
  }
  if (options.service === "local" && options.local.capabilities === "none" && tools !== undefined) {
    throw new TypeError("local none capability must not send function tools");
  }
  if (
    tools !== undefined &&
    (!Array.isArray(tools) ||
      tools.length > MAX_TOOL_CALLS ||
      tools.some((tool) => {
        if (!isObject(tool) || tool["type"] !== "function" || !isObject(tool["function"])) {
          return true;
        }
        return (
          typeof tool["function"]["name"] !== "string" || !isObject(tool["function"]["parameters"])
        );
      }))
  ) {
    throw new TypeError("chat completions supports only function tools");
  }
  validateChatCompletionsOptionsForModel(selectedModel, options);
  const cerebrasSettings =
    options.service === "cerebras"
      ? cerebrasRequestSettings(selectedModel, options.cerebras)
      : undefined;
  const groqSettings =
    options.service === "groq" ? groqRequestSettings(selectedModel, options.groq) : undefined;
  const providerTools =
    Array.isArray(tools) &&
    (options.service === "stepfun" ||
      options.service === "gmi-cloud" ||
      options.service === "siliconflow-cn" ||
      options.service === "openrouter" ||
      options.service === "deepseek" ||
      options.service === "deepinfra" ||
      options.service === "mistral" ||
      options.service === "together" ||
      options.service === "moonshot" ||
      options.service === "groq" ||
      options.service === "venice" ||
      options.service === "coreweave" ||
      isSimpleChatService(options.service))
      ? toolsWithoutStrict(tools)
      : Array.isArray(tools) && options.service === "cerebras" && selectedModel === "qwen-3.8-27b"
        ? cerebrasQwenStrictTools(tools)
        : undefined;
  const request: ControlObject = {
    ...fields,
    ...(options.service === "stepfun"
      ? {
          messages: fields["messages"].map((message) => {
            if (!isObject(message) || message["role"] !== "assistant") return message;
            // Reasoning is canonical output; the assistant input schema does not document it.
            const projected = { ...message };
            Reflect.deleteProperty(projected, "reasoning");
            return projected;
          }),
        }
      : {}),
    ...(providerTools === undefined ? {} : { tools: providerTools }),
    model: selectedModel,
    ...(options.service === "gmi-cloud" ? { context_length_exceeded_behavior: "error" } : {}),
    stream:
      options.service === "moonshot"
        ? options.moonshot.responseMode === "sse"
        : options.service === "local"
          ? options.local.responseMode === "sse"
          : options.service !== "siliconflow-cn" &&
            options.service !== "openrouter" &&
            options.service !== "venice" &&
            options.service !== "coreweave" &&
            options.service !== "novita",
    ...(options.service === "openrouter"
      ? {
          provider: {
            ...(options.openrouter.only === undefined ? {} : { only: options.openrouter.only }),
            data_collection: options.openrouter.dataCollection,
            allow_fallbacks: options.openrouter.allowFallbacks,
            ...(options.openrouter.sort === undefined ? {} : { sort: options.openrouter.sort }),
            ...(options.openrouter.requireParameters === undefined
              ? {}
              : { require_parameters: options.openrouter.requireParameters }),
          },
        }
      : {}),
    ...(options.service === "cerebras"
      ? cerebrasSettings
      : options.service === "groq"
        ? groqSettings
        : options.service === "fireworks"
          ? {
              stream_options: { include_usage: true },
              ...(options.fireworks.reasoningEffort === undefined
                ? {}
                : { reasoning_effort: options.fireworks.reasoningEffort }),
              ...(options.fireworks.reasoningHistory === undefined
                ? {}
                : { reasoning_history: options.fireworks.reasoningHistory }),
            }
          : options.service === "venice"
            ? {
                venice_parameters: {
                  include_venice_system_prompt: options.venice.includeSystemPrompt,
                  enable_web_search: "off",
                  enable_web_scraping: false,
                  enable_web_citations: false,
                  include_search_results_in_stream: false,
                  return_search_results_as_documents: false,
                  enable_x_search: false,
                },
              }
            : options.service === "coreweave"
              ? {}
              : options.service === "moonshot"
                ? {
                    ...(options.moonshot.reasoningEffort === undefined
                      ? {}
                      : { reasoning_effort: options.moonshot.reasoningEffort }),
                    ...(options.moonshot.thinking === undefined
                      ? {}
                      : { thinking: options.moonshot.thinking }),
                    max_completion_tokens: options.moonshot.maxCompletionTokens,
                    prompt_cache_options: {
                      mode: "implicit",
                      ttl: options.moonshot.cacheWriteTtl,
                    },
                    ...(options.moonshot.responseMode === "sse"
                      ? { stream_options: { include_usage: true } }
                      : {}),
                  }
                : options.service === "stepfun" ||
                    options.service === "local" ||
                    options.service === "siliconflow-cn" ||
                    options.service === "deepinfra" ||
                    options.service === "mistral" ||
                    options.service === "together" ||
                    options.service === "nvidia" ||
                    options.service === "openrouter" ||
                    options.service === "novita"
                  ? {}
                  : { stream_options: { include_usage: true } }),
    ...(options.service === "local" &&
    options.local.usage === true &&
    options.local.responseMode === "sse"
      ? { stream_options: { include_usage: true } }
      : {}),
    ...(options.service === "deepseek"
      ? {
          thinking: { type: options.thinking.enabled ? "enabled" : "disabled" },
          // Thinking off is the `thinking` field alone: the host documents no "none" effort.
          ...(options.thinking.enabled ? { reasoning_effort: options.thinking.effort } : {}),
          max_tokens: DEEPSEEK_MAX_OUTPUT_TOKENS,
        }
      : {}),
    ...(options.service === "novita" ? { max_tokens: options.novita.maxOutputTokens } : {}),
    ...(options.service === "openrouter"
      ? { max_tokens: options.openrouter.maxOutputTokens ?? OPENROUTER_MAX_OUTPUT_TOKENS }
      : {}),
    ...(isAlibabaService(options.service) && "thinking" in options && options.thinking
      ? { enable_thinking: options.thinking.enabled }
      : {}),
  };
  return boundedJson(request);
}

function toolsWithoutStrict(tools: readonly ControlValue[]): ControlValue[] {
  // Local argument checks remain authoritative; these adapters do not request strict tool mode.
  return tools.map((tool) => {
    if (!isObject(tool) || !isObject(tool["function"])) return tool;
    const fn = { ...tool["function"] };
    Reflect.deleteProperty(fn, "strict");
    return { ...tool, function: fn };
  });
}

/** A user content part built by `imageParts.chat`: text or a data-URL image. */
function isUserPart(part: ControlValue): boolean {
  if (!isObject(part) || Object.keys(part).length !== 2) return false;
  if (part["type"] === "text") return typeof part["text"] === "string";
  const image = part["image_url"];
  return (
    part["type"] === "image_url" &&
    isObject(image) &&
    Object.keys(image).length === 1 &&
    typeof image["url"] === "string" &&
    image["url"].startsWith("data:image/")
  );
}

function supportedMessage(
  value: ControlValue,
  options: CapturedChatCompletionsOptions,
  model: string,
): boolean {
  if (!isObject(value)) return false;
  const service = options.service;
  const role = value["role"];
  if (role === "system" || role === "user") {
    if (Object.keys(value).length !== 2) return false;
    const content = value["content"];
    return (
      typeof content === "string" ||
      (role === "user" && Array.isArray(content) && content.length > 0 && content.every(isUserPart))
    );
  }
  if (role === "assistant") {
    const keys = Object.keys(value);
    const reasoningField = reasoningFieldsFor(service)[0];
    const hasReasoning = reasoningField !== undefined && Object.hasOwn(value, reasoningField);
    const hasReasoningDetails =
      service === "openrouter" && Object.hasOwn(value, "reasoning_details");
    const supportedKeys = new Set(["role", "content", "tool_calls"]);
    if (reasoningField !== undefined) supportedKeys.add(reasoningField);
    if (service === "openrouter") supportedKeys.add("reasoning_details");
    if (
      !keys.includes("content") ||
      keys.some((key) => !supportedKeys.has(key)) ||
      (hasReasoning &&
        (reasoningField === undefined ||
          (typeof value[reasoningField] !== "string" &&
            !(service === "groq" && value[reasoningField] === null)))) ||
      (service === "moonshot" &&
        hasReasoning &&
        !moonshotThinkingEnabled(model, options.moonshot)) ||
      (hasReasoningDetails && !supportedOpenRouterReasoningDetails(value["reasoning_details"])) ||
      !Object.hasOwn(value, "content") ||
      (service === "moonshot"
        ? typeof value["content"] !== "string"
        : value["content"] !== null && typeof value["content"] !== "string")
    ) {
      return false;
    }
    const toolCalls = value["tool_calls"];
    if (service === "novita" && toolCalls !== undefined) return false;
    const baseKeys = 2 + Number(hasReasoning) + Number(hasReasoningDetails);
    return (
      (keys.length === baseKeys && toolCalls === undefined) ||
      (keys.length === baseKeys + 1 &&
        Object.hasOwn(value, "tool_calls") &&
        Array.isArray(toolCalls) &&
        toolCalls.every((call) => {
          if (!isObject(call) || call["type"] !== "function" || !isObject(call["function"])) {
            return false;
          }
          return (
            Object.keys(call).length === 3 &&
            typeof call["id"] === "string" &&
            typeof call["function"]["name"] === "string" &&
            typeof call["function"]["arguments"] === "string"
          );
        }))
    );
  }
  if (role === "tool") {
    return (
      service !== "novita" &&
      Object.keys(value).length === 3 &&
      typeof value["tool_call_id"] === "string" &&
      typeof value["content"] === "string"
    );
  }
  return false;
}

export function supportedOpenRouterReasoningDetails(
  value: unknown,
): value is readonly ControlValue[] {
  if (!Array.isArray(value)) return false;
  return value.every((item, index) => {
    if (!isObject(item)) return false;
    const type = item["type"];
    const supported =
      type === "reasoning.summary"
        ? ["type", "summary", "id", "format", "index"]
        : type === "reasoning.encrypted"
          ? ["type", "data", "id", "format", "index"]
          : type === "reasoning.text"
            ? ["type", "text", "signature", "id", "format", "index"]
            : [];
    const keys = Reflect.ownKeys(item);
    if (
      supported.length === 0 ||
      keys.some((key) => typeof key !== "string" || !supported.includes(key)) ||
      (Object.hasOwn(item, "id") && item["id"] !== null && typeof item["id"] !== "string") ||
      (Object.hasOwn(item, "format") && typeof item["format"] !== "string") ||
      (Object.hasOwn(item, "index") && item["index"] !== index)
    ) {
      return false;
    }
    if (type === "reasoning.summary") return typeof item["summary"] === "string";
    if (type === "reasoning.encrypted") return typeof item["data"] === "string";
    return (
      typeof item["text"] === "string" &&
      (!Object.hasOwn(item, "signature") ||
        item["signature"] === null ||
        typeof item["signature"] === "string")
    );
  });
}
