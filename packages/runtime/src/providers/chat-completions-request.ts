import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";

export const MAX_TOOL_CALLS = 128;

export interface ChatCompletionsSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

export type ChatCompletionsService = "openai" | "deepseek" | "cerebras";
export type DeepSeekReasoningEffort = "low" | "high" | "max";
export type CerebrasReasoningEffort = "none" | "low" | "medium" | "high";

export interface CerebrasChatCompletionsSettings {
  readonly reasoningEffort?: CerebrasReasoningEffort;
  readonly clearThinking?: boolean;
}

export interface ChatCompletionsOptions {
  readonly service?: ChatCompletionsService;
  readonly thinking?: {
    readonly enabled?: boolean;
    readonly effort?: DeepSeekReasoningEffort;
  };
  readonly cerebras?: CerebrasChatCompletionsSettings;
}

export type CapturedChatCompletionsOptions =
  | { readonly service: "openai" }
  | {
      readonly service: "deepseek";
      readonly thinking: {
        readonly enabled: boolean;
        readonly effort: DeepSeekReasoningEffort;
      };
    }
  | {
      readonly service: "cerebras";
      readonly cerebras: CerebrasChatCompletionsSettings;
    };

export function captureChatCompletionsOptions(
  options: ChatCompletionsOptions = {},
): CapturedChatCompletionsOptions {
  if (
    options === null ||
    typeof options !== "object" ||
    (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)
  ) {
    throw new TypeError("chat completions options must be a plain object");
  }
  const optionKeys = Reflect.ownKeys(options);
  if (optionKeys.some((key) => key !== "service" && key !== "thinking" && key !== "cerebras")) {
    throw new TypeError("chat completions options contain an unsupported field");
  }
  for (const key of optionKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("chat completions options must contain data values");
    }
  }
  const service = options.service === undefined ? "openai" : options.service;
  if (service !== "openai" && service !== "deepseek" && service !== "cerebras") {
    throw new TypeError("chat completions service is unsupported");
  }
  if (service === "openai") {
    if (options.thinking !== undefined || options.cerebras !== undefined) {
      throw new TypeError("service-specific reasoning options require their matching service");
    }
    return Object.freeze({ service });
  }

  if (service === "cerebras") {
    if (options.thinking !== undefined) {
      throw new TypeError("DeepSeek thinking options require the DeepSeek service");
    }
    const rawCerebras = options.cerebras;
    if (
      rawCerebras !== undefined &&
      (rawCerebras === null ||
        typeof rawCerebras !== "object" ||
        (Object.getPrototypeOf(rawCerebras) !== Object.prototype &&
          Object.getPrototypeOf(rawCerebras) !== null))
    ) {
      throw new TypeError("Cerebras reasoning options must be a plain object");
    }
    const cerebrasKeys = rawCerebras === undefined ? [] : Reflect.ownKeys(rawCerebras);
    if (cerebrasKeys.some((key) => key !== "reasoningEffort" && key !== "clearThinking")) {
      throw new TypeError("Cerebras reasoning options contain an unsupported field");
    }
    for (const key of cerebrasKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawCerebras as object, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("Cerebras reasoning options must contain data values");
      }
    }
    const reasoningEffort = rawCerebras?.reasoningEffort;
    const clearThinking = rawCerebras?.clearThinking;
    if (
      reasoningEffort !== undefined &&
      reasoningEffort !== "none" &&
      reasoningEffort !== "low" &&
      reasoningEffort !== "medium" &&
      reasoningEffort !== "high"
    ) {
      throw new TypeError("Cerebras reasoning effort must be none, low, medium, or high");
    }
    if (clearThinking !== undefined && typeof clearThinking !== "boolean") {
      throw new TypeError("Cerebras clear thinking must be a boolean");
    }
    return Object.freeze({
      service,
      cerebras: Object.freeze({
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        ...(clearThinking === undefined ? {} : { clearThinking }),
      }),
    });
  }

  if (options.cerebras !== undefined) {
    throw new TypeError("Cerebras reasoning options require the Cerebras service");
  }

  const rawThinking = options.thinking;
  if (
    rawThinking !== undefined &&
    (rawThinking === null ||
      typeof rawThinking !== "object" ||
      (Object.getPrototypeOf(rawThinking) !== Object.prototype &&
        Object.getPrototypeOf(rawThinking) !== null))
  ) {
    throw new TypeError("DeepSeek thinking options must be a plain object");
  }
  const thinkingKeys = rawThinking === undefined ? [] : Reflect.ownKeys(rawThinking);
  if (thinkingKeys.some((key) => key !== "enabled" && key !== "effort")) {
    throw new TypeError("DeepSeek thinking options contain an unsupported field");
  }
  for (const key of thinkingKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(rawThinking as object, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("DeepSeek thinking options must contain data values");
    }
  }
  const enabled = rawThinking?.enabled === undefined ? true : rawThinking.enabled;
  const effort = rawThinking?.effort === undefined ? "high" : rawThinking.effort;
  if (typeof enabled !== "boolean") {
    throw new TypeError("DeepSeek thinking enabled must be a boolean");
  }
  if (effort !== "low" && effort !== "high" && effort !== "max") {
    throw new TypeError("DeepSeek reasoning effort must be low, high, or max");
  }
  return Object.freeze({
    service,
    thinking: Object.freeze({ enabled, effort }),
  });
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function containsControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function text(value: unknown, label: string, max = 256): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    containsControlCharacter(value)
  ) {
    throw new TypeError(`${label} must be a non-empty bounded string`);
  }
  return value;
}

function boundedJson(value: ControlValue): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("provider request must be JSON compatible");
  parseControlFrame(new TextEncoder().encode(`${json}\n`));
  return json;
}

export function cerebrasDefaultReasoning(model: string): boolean | undefined {
  switch (model) {
    case "qwen-3.8-27b":
    case "gpt-oss-120b":
    case "kimi-k2.7-code":
      return true;
    case "gemma-4-31b":
      return false;
    default:
      return undefined;
  }
}

function cerebrasRequestSettings(
  model: string,
  settings: CerebrasChatCompletionsSettings,
): ControlObject {
  const knownModel = cerebrasDefaultReasoning(model) !== undefined;
  const effort = settings.reasoningEffort;
  if (effort !== undefined) {
    if (!knownModel) {
      throw new TypeError("Cerebras reasoning effort is unsupported for this undocumented model");
    }
    if (model === "gpt-oss-120b" && effort === "none") {
      throw new TypeError("Cerebras gpt-oss-120b does not support disabling reasoning");
    }
    if (model === "kimi-k2.7-code") {
      throw new TypeError("Cerebras kimi-k2.7-code ignores reasoning effort");
    }
  }
  if (settings.clearThinking !== undefined && model !== "qwen-3.8-27b") {
    throw new TypeError("Cerebras clear thinking is supported only by qwen-3.8-27b");
  }
  return {
    ...(knownModel ? { reasoning_format: "parsed" } : {}),
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
    ...(settings.clearThinking === undefined ? {} : { clear_thinking: settings.clearThinking }),
  };
}

function cerebrasQwenStrictSchema(value: ControlValue): ControlValue {
  if (!isObject(value)) return value;
  const projected: Record<string, ControlValue | undefined> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "pattern" || key === "minLength" || key === "maxLength") continue;
    if (key === "properties" && isObject(child)) {
      const properties: Record<string, ControlValue | undefined> = {};
      for (const [name, schema] of Object.entries(child)) {
        properties[name] = schema === undefined ? undefined : cerebrasQwenStrictSchema(schema);
      }
      projected[key] = properties;
    } else if (key === "items" && isObject(child)) {
      projected[key] = cerebrasQwenStrictSchema(child);
    } else if (key === "items" && Array.isArray(child)) {
      projected[key] = child.map(cerebrasQwenStrictSchema);
    } else if (key === "additionalProperties" && isObject(child)) {
      projected[key] = cerebrasQwenStrictSchema(child);
    } else {
      projected[key] = child;
    }
  }
  return projected;
}

function cerebrasQwenStrictTools(tools: readonly ControlValue[]): ControlValue[] {
  return tools.map((tool) => {
    if (!isObject(tool) || !isObject(tool["function"])) return tool;
    const fn = tool["function"];
    const parameters = fn["parameters"];
    if (!isObject(parameters)) return tool;
    return {
      ...tool,
      function: { ...fn, parameters: cerebrasQwenStrictSchema(parameters) },
    };
  });
}

export function validateChatCompletionsOptionsForModel(
  model: string,
  options: CapturedChatCompletionsOptions,
): void {
  if (options.service === "cerebras") {
    cerebrasRequestSettings(text(model, "model"), options.cerebras);
  }
}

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
  if (!fields["messages"].every((message) => supportedMessage(message, options.service))) {
    throw new TypeError("chat completions supports only text messages and function-tool history");
  }
  const tools = fields["tools"];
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
  const selectedModel = text(model, "model");
  validateChatCompletionsOptionsForModel(selectedModel, options);
  const cerebrasSettings =
    options.service === "cerebras"
      ? cerebrasRequestSettings(selectedModel, options.cerebras)
      : undefined;
  const providerTools =
    Array.isArray(tools) && options.service === "deepseek"
      ? tools.map((tool) => {
          if (!isObject(tool) || !isObject(tool["function"])) return tool;
          const fn = { ...tool["function"] };
          Reflect.deleteProperty(fn, "strict");
          return { ...tool, function: fn };
        })
      : Array.isArray(tools) && options.service === "cerebras" && selectedModel === "qwen-3.8-27b"
        ? cerebrasQwenStrictTools(tools)
        : undefined;
  const request: ControlObject = {
    ...fields,
    ...(providerTools === undefined ? {} : { tools: providerTools }),
    model: selectedModel,
    stream: true,
    ...(options.service === "cerebras"
      ? cerebrasSettings
      : { stream_options: { include_usage: true } }),
    ...(options.service === "deepseek"
      ? {
          thinking: { type: options.thinking.enabled ? "enabled" : "disabled" },
          reasoning_effort: options.thinking.enabled ? options.thinking.effort : "none",
        }
      : {}),
  };
  return boundedJson(request);
}

function supportedMessage(value: ControlValue, service: ChatCompletionsService): boolean {
  if (!isObject(value)) return false;
  const role = value["role"];
  if (role === "system" || role === "user") {
    return Object.keys(value).length === 2 && typeof value["content"] === "string";
  }
  if (role === "assistant") {
    const keys = Object.keys(value);
    const reasoningField =
      service === "deepseek"
        ? "reasoning_content"
        : service === "cerebras"
          ? "reasoning"
          : undefined;
    const hasReasoning = reasoningField !== undefined && Object.hasOwn(value, reasoningField);
    const supportedKeys = new Set(["role", "content", "tool_calls"]);
    if (reasoningField !== undefined) supportedKeys.add(reasoningField);
    if (
      !keys.includes("content") ||
      keys.some((key) => !supportedKeys.has(key)) ||
      (hasReasoning &&
        (reasoningField === undefined || typeof value[reasoningField] !== "string")) ||
      !Object.hasOwn(value, "content") ||
      (value["content"] !== null && typeof value["content"] !== "string")
    ) {
      return false;
    }
    const toolCalls = value["tool_calls"];
    const baseKeys = 2 + (hasReasoning ? 1 : 0);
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
      Object.keys(value).length === 3 &&
      typeof value["tool_call_id"] === "string" &&
      typeof value["content"] === "string"
    );
  }
  return false;
}
