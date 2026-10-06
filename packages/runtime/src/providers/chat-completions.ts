import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "./safe-progress.ts";

const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";
const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
const CEREBRAS_ENDPOINT = "https://api.cerebras.ai/v1/chat/completions";
const MAX_STREAM_BYTES = 4 * 1_048_576;
const MAX_EVENTS = 4096;
const MAX_TEXT_BYTES = 1_048_576;
const MAX_ARGUMENT_BYTES = 1_048_576;
const MAX_TOOL_CALLS = 128;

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

export interface ChatCompletionsRequest {
  readonly selection: ChatCompletionsSelection;
  readonly body: ControlObject;
  readonly service?: ChatCompletionsService;
  readonly thinking?: ChatCompletionsOptions["thinking"];
  readonly cerebras?: CerebrasChatCompletionsSettings;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
}

export interface ChatCompletionsRawEvent {
  readonly type: string;
  readonly sseEvent: string | null;
  readonly id: string | null;
  readonly data: string;
  readonly raw: string;
  readonly payload: ControlObject | null;
}

export interface ChatCompletionsToolCall {
  readonly itemId: string;
  readonly callId: string;
  readonly name: string;
  readonly arguments: string;
}

type ChatCompletionsError =
  | { readonly kind: "provider"; readonly code?: string; readonly message?: string }
  | { readonly kind: "provider-incomplete"; readonly reason?: string }
  | {
      readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
      readonly status: number;
    }
  | {
      readonly kind: "transport" | "protocol" | "cancelled" | "http";
      readonly phase?: "request" | "stream";
      readonly reason?: string;
      readonly status?: number;
    }
  | { readonly kind: "cancelled-before-send" };

interface ResultBase {
  readonly provider:
    | "openai-chat-completions"
    | "deepseek-chat-completions"
    | "cerebras-chat-completions";
  readonly accountId: string;
  readonly model: string;
  readonly text: string;
  readonly reasoningContent?: string;
  readonly toolCalls: readonly ChatCompletionsToolCall[];
  readonly usage: ControlObject | null;
  readonly events: readonly ChatCompletionsRawEvent[];
}

export type ChatCompletionsResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: {
        readonly kind: "provider";
        readonly code?: string;
        readonly message?: string;
      };
    })
  | (ResultBase & {
      readonly status: "incomplete";
      readonly error: { readonly kind: "provider-incomplete"; readonly reason?: string };
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: {
        readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
        readonly status: number;
      };
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: {
        readonly kind: "transport" | "protocol" | "cancelled" | "http";
        readonly phase?: "request" | "stream";
        readonly reason?: string;
        readonly status?: number;
      };
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: { readonly kind: "cancelled-before-send" };
    });

interface PinnedSelection extends ChatCompletionsSelection {}

interface MutableToolCall {
  readonly index: number;
  readonly nameParts: string[];
  readonly argumentParts: string[];
  nameBytes: number;
  argumentBytes: number;
  id?: string;
}

class ChatCompletionsProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function protocolError(reason: string): never {
  throw new ChatCompletionsProtocolError(reason);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function containsControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function text(value: unknown, label: string, max = 256): string {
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

function pinSelection(selection: ChatCompletionsSelection): PinnedSelection {
  if (
    selection === null ||
    typeof selection !== "object" ||
    (Object.getPrototypeOf(selection) !== Object.prototype &&
      Object.getPrototypeOf(selection) !== null)
  ) {
    throw new TypeError("provider selection must explicitly identify account, API key, and model");
  }
  const keys = Reflect.ownKeys(selection);
  if (keys.length !== 3 || !["accountId", "apiKey", "model"].every((key) => keys.includes(key))) {
    throw new TypeError("provider selection must explicitly identify account, API key, and model");
  }
  const selected = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(selection, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("provider selection must contain data values");
    }
    return descriptor.value;
  };
  const apiKey = text(selected("apiKey"), "API key", 8192);
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) throw new TypeError("API key must be an ASCII bearer token");
  return Object.freeze({
    accountId: text(selected("accountId"), "account identity"),
    apiKey,
    model: text(selected("model"), "model"),
  });
}

function boundedJson(value: ControlValue): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("provider request must be JSON compatible");
  parseControlFrame(new TextEncoder().encode(`${json}\n`));
  return json;
}

function cerebrasDefaultReasoning(model: string): boolean | undefined {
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

function requestBody(
  body: ControlObject,
  selection: PinnedSelection,
  options: CapturedChatCompletionsOptions,
): string {
  const serialized = serializeChatCompletionsRequestBody(body, selection.model, options);
  if (reflectsSelectedCredential(serialized, selection.apiKey)) {
    throw new TypeError("chat completions request context contains the selected credential");
  }
  return serialized;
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

function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

interface StreamState {
  readonly selection: PinnedSelection;
  readonly options: CapturedChatCompletionsOptions;
  readonly projectProgress: (value: string, complete?: boolean) => boolean;
  readonly events: ChatCompletionsRawEvent[];
  readonly textParts: string[];
  readonly reasoningParts: string[];
  readonly calls: Map<number, MutableToolCall>;
  textBytes: number;
  reasoningBytes: number;
  hasReasoning: boolean;
  completionId?: string;
  finishReason?: string;
  usage: ControlObject | null;
}

function partialText(state: StreamState): string {
  return state.textParts.join("");
}

function providerError(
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

function base(
  selection: PinnedSelection,
  state: StreamState,
  toolCalls: readonly ChatCompletionsToolCall[] = [],
): ResultBase {
  return {
    provider:
      state.options.service === "deepseek"
        ? "deepseek-chat-completions"
        : state.options.service === "cerebras"
          ? "cerebras-chat-completions"
          : "openai-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: partialText(state),
    ...(state.hasReasoning ? { reasoningContent: state.reasoningParts.join("") } : {}),
    toolCalls: Object.freeze([...toolCalls]),
    usage: state.usage,
    events: Object.freeze([...state.events]),
  };
}

function failure(
  selection: PinnedSelection,
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "incomplete" | "cancelled",
  error: ChatCompletionsError,
): ChatCompletionsResult {
  const result = base(selection, state);
  return Object.freeze({ ...result, status, error }) as ChatCompletionsResult;
}

function requiredText(value: unknown, reason: string, max = 256): string {
  try {
    return text(value, reason, max);
  } catch {
    return protocolError(reason);
  }
}

function boundedIndex(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) >= MAX_TOOL_CALLS
  ) {
    protocolError("invalid-tool-call-index");
  }
  return value as number;
}

function bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function cerebrasReasoningExpected(
  model: string,
  settings: CerebrasChatCompletionsSettings,
): boolean | undefined {
  return settings.reasoningEffort === undefined
    ? cerebrasDefaultReasoning(model)
    : settings.reasoningEffort !== "none";
}

function appendReasoningDelta(state: StreamState, value: unknown): void {
  if (value === undefined || value === null) return;
  if (
    (state.options.service !== "deepseek" && state.options.service !== "cerebras") ||
    (state.options.service === "deepseek" && !state.options.thinking.enabled) ||
    (state.options.service === "cerebras" &&
      cerebrasReasoningExpected(state.selection.model, state.options.cerebras) === false)
  ) {
    protocolError("unexpected-reasoning-content");
  }
  if (typeof value !== "string") protocolError("malformed-reasoning-content");
  state.reasoningBytes += bytes(value);
  if (state.reasoningBytes > MAX_TEXT_BYTES) protocolError("reasoning-content-limit-exceeded");
  state.reasoningParts.push(value);
  state.hasReasoning = true;
  if (reflectsSelectedCredential(state.reasoningParts.join(""), state.selection.apiKey)) {
    protocolError("credential-reflected-in-response");
  }
}

function updateUsage(state: StreamState, value: ControlValue | undefined): void {
  if (value === undefined || value === null) return;
  if (!isObject(value)) protocolError("malformed-usage");
  if (state.usage !== null && JSON.stringify(state.usage) !== JSON.stringify(value)) {
    protocolError("usage-mismatch");
  }
  state.usage = freezeTree(value);
}

function appendToolDelta(state: StreamState, raw: ControlValue): void {
  if (!isObject(raw)) protocolError("malformed-tool-call-delta");
  const index = boundedIndex(raw["index"]);
  let call = state.calls.get(index);
  if (!call) {
    if (state.calls.size >= MAX_TOOL_CALLS) protocolError("tool-call-count-limit-exceeded");
    call = { index, nameParts: [], argumentParts: [], nameBytes: 0, argumentBytes: 0 };
    state.calls.set(index, call);
  }

  const id = raw["id"];
  if (id !== undefined && !(state.options.service === "cerebras" && id === null)) {
    const checkedId = requiredText(id, "malformed-tool-call-id");
    if (call.id !== undefined && call.id !== checkedId) protocolError("tool-call-id-mismatch");
    call.id = checkedId;
  }
  if (raw["type"] !== undefined && raw["type"] !== "function") {
    protocolError("unsupported-tool-call-type");
  }
  if (
    Reflect.ownKeys(raw).some(
      (key) => key !== "index" && key !== "id" && key !== "type" && key !== "function",
    )
  ) {
    protocolError("unsupported-tool-call-field");
  }
  if (raw["function"] === undefined) return;
  const fn = object(raw["function"]);
  if (!fn) protocolError("malformed-function-delta");
  if (Reflect.ownKeys(fn).some((key) => key !== "name" && key !== "arguments")) {
    protocolError("unsupported-function-delta-field");
  }
  const name = fn["name"];
  if (name !== undefined && !(state.options.service === "cerebras" && name === null)) {
    if (typeof name !== "string") protocolError("malformed-tool-name-delta");
    call.nameBytes += bytes(name);
    if (call.nameBytes > 256) protocolError("tool-name-limit-exceeded");
    call.nameParts.push(name);
  }
  const args = fn["arguments"];
  if (args !== undefined && !(state.options.service === "cerebras" && args === null)) {
    if (typeof args !== "string") protocolError("malformed-tool-arguments-delta");
    call.argumentBytes += bytes(args);
    if (call.argumentBytes > MAX_ARGUMENT_BYTES) protocolError("tool-arguments-limit-exceeded");
    call.argumentParts.push(args);
  }
}

function finalizedCalls(state: StreamState): readonly ChatCompletionsToolCall[] {
  const indexes = [...state.calls.keys()].toSorted((left, right) => left - right);
  if (indexes.some((index, position) => index !== position)) protocolError("tool-call-index-gap");
  const ids = new Set<string>();
  return Object.freeze(
    indexes.map((index) => {
      const call = state.calls.get(index);
      const callId = call?.id;
      const name = call?.nameParts.join("");
      const args = call?.argumentParts.join("");
      if (!call || !callId || !name || args === undefined || ids.has(callId)) {
        protocolError("incomplete-tool-call");
      }
      requiredText(name, "malformed-tool-name");
      let parsed: ControlValue;
      try {
        parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
      } catch {
        protocolError("malformed-tool-arguments");
      }
      if (!isObject(parsed)) protocolError("tool-arguments-not-object");
      ids.add(callId);
      return Object.freeze({ itemId: callId, callId, name, arguments: args });
    }),
  );
}

function finish(state: StreamState): ChatCompletionsResult {
  const reason = state.finishReason;
  if (reason === undefined) protocolError("missing-finish-reason");
  if (reason === "length" || reason === "content_filter") {
    return failure(state.selection, state, "incomplete", {
      kind: "provider-incomplete",
      reason,
    });
  }
  if (reason !== "stop" && reason !== "tool_calls") {
    return failure(state.selection, state, "incomplete", {
      kind: "provider-incomplete",
      reason: "unsupported-finish-reason",
    });
  }
  const calls = finalizedCalls(state);
  if ((reason === "tool_calls") !== calls.length > 0) {
    protocolError("finish-reason-tool-call-mismatch");
  }
  const reasoningExpected =
    state.options.service === "deepseek"
      ? state.options.thinking.enabled
      : state.options.service === "cerebras"
        ? cerebrasReasoningExpected(state.selection.model, state.options.cerebras) === true
        : false;
  if (reasoningExpected && !state.hasReasoning) {
    return failure(state.selection, state, "incomplete", {
      kind: "provider-incomplete",
      reason: "missing-reasoning-content",
    });
  }
  const result = base(state.selection, state, calls);
  if (!state.projectProgress(result.text, true)) protocolError("credential-reflected-in-response");
  return Object.freeze({ ...result, status: "completed" });
}

function processEvent(
  state: StreamState,
  event: ChatCompletionsRawEvent,
): ChatCompletionsResult | undefined {
  state.events.push(freezeTree(event));
  if (event.payload === null) return finish(state);
  const chunk = event.payload;
  if (chunk["error"] !== undefined) {
    return failure(state.selection, state, "failed", providerError(chunk["error"]));
  }
  if (chunk["object"] !== "chat.completion.chunk") protocolError("unexpected-chunk-object");
  const id = requiredText(chunk["id"], "malformed-completion-id");
  if (state.completionId !== undefined && state.completionId !== id) {
    protocolError("completion-id-mismatch");
  }
  state.completionId = id;
  updateUsage(state, chunk["usage"]);
  const rawChoices = chunk["choices"];
  if (state.options.service === "cerebras" && (rawChoices === undefined || rawChoices === null)) {
    if (state.finishReason === undefined) protocolError("empty-choices-before-finish");
    return undefined;
  }
  if (!Array.isArray(rawChoices)) protocolError("malformed-choices");
  const choices = rawChoices;
  if (choices.length === 0) {
    if (state.finishReason === undefined) protocolError("empty-choices-before-finish");
    return undefined;
  }
  if (choices.length !== 1) protocolError("unsupported-choice-count");
  if (state.finishReason !== undefined) protocolError("choice-after-finish");
  const choice = object(choices[0]);
  if (!choice || choice["index"] !== 0) protocolError("unsupported-choice-index");
  if (choice["logprobs"] !== undefined && choice["logprobs"] !== null) {
    protocolError("unsupported-logprobs");
  }
  const reason = choice["finish_reason"];
  const rawDelta = choice["delta"];
  const delta = object(rawDelta);
  const terminalWithoutDelta =
    state.options.service === "cerebras" &&
    (rawDelta === undefined || rawDelta === null) &&
    typeof reason === "string";
  if (!delta && !terminalWithoutDelta) protocolError("malformed-choice-delta");
  const acceptedDelta = delta ?? {};
  if (
    Reflect.ownKeys(acceptedDelta).some(
      (key) =>
        key !== "role" &&
        key !== "content" &&
        key !== "tool_calls" &&
        !(key === "reasoning_content" && state.options.service === "deepseek") &&
        !(key === "reasoning" && state.options.service === "cerebras"),
    )
  ) {
    protocolError("unsupported-choice-delta-field");
  }
  if (
    acceptedDelta["role"] !== undefined &&
    !(state.options.service === "cerebras" && acceptedDelta["role"] === null) &&
    acceptedDelta["role"] !== "assistant"
  ) {
    protocolError("unexpected-message-role");
  }
  const content = acceptedDelta["content"];
  if (content !== undefined && content !== null) {
    if (typeof content !== "string") protocolError("unsupported-message-content");
    state.textBytes += bytes(content);
    if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
    state.textParts.push(content);
    if (!state.projectProgress(partialText(state)))
      protocolError("credential-reflected-in-response");
  }
  const reasoningField =
    state.options.service === "deepseek"
      ? "reasoning_content"
      : state.options.service === "cerebras"
        ? "reasoning"
        : undefined;
  appendReasoningDelta(
    state,
    reasoningField === undefined ? undefined : acceptedDelta[reasoningField],
  );
  const toolCalls = acceptedDelta["tool_calls"];
  if (toolCalls !== undefined && !(state.options.service === "cerebras" && toolCalls === null)) {
    if (!Array.isArray(toolCalls) || toolCalls.length > MAX_TOOL_CALLS) {
      protocolError("malformed-tool-call-deltas");
    }
    for (const toolCall of toolCalls) appendToolDelta(state, toolCall);
  }
  if (reason !== undefined && reason !== null) {
    if (typeof reason !== "string") protocolError("malformed-finish-reason");
    state.finishReason = reason;
  }
  return undefined;
}

interface SseParserOptions {
  readonly onEvent: (event: ChatCompletionsRawEvent) => boolean;
}

class SseParser {
  readonly #onEvent: SseParserOptions["onEvent"];
  #line = "";
  #pendingCR = false;
  #frame = "";
  #frameBytes = 0;
  #data: string[] = [];
  #event: string | null = null;
  #id: string | null = null;
  #frames = 0;
  #stopped = false;

  constructor({ onEvent }: SseParserOptions) {
    this.#onEvent = onEvent;
  }

  feed(value: string): void {
    for (const char of value) {
      if (this.#pendingCR) {
        this.#pendingCR = false;
        this.#processLine(char === "\n" ? "\r\n" : "\r");
        if (this.#stopped) return;
        if (char === "\n") continue;
      }
      if (char === "\r") this.#pendingCR = true;
      else if (char === "\n") {
        this.#processLine("\n");
        if (this.#stopped) return;
      } else {
        this.#line += char;
        if (this.#line.length > MAX_CONTROL_FRAME_BYTES) protocolError("event-limit-exceeded");
      }
    }
  }

  finish(): void {
    if (this.#pendingCR) {
      this.#pendingCR = false;
      this.#processLine("\r");
    }
    this.#line = "";
    this.#reset();
  }

  #processLine(delimiter: string): void {
    const line = this.#line;
    this.#line = "";
    this.#frame += line + delimiter;
    this.#frameBytes += bytes(line + delimiter);
    if (this.#frameBytes > MAX_CONTROL_FRAME_BYTES) protocolError("event-limit-exceeded");
    if (line === "") {
      this.#dispatch();
      return;
    }
    if (line.startsWith(":")) return;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.#data.push(value);
    else if (field === "event") this.#event = value || null;
    else if (field === "id" && !value.includes("\0")) this.#id = value;
  }

  #dispatch(): void {
    if (this.#data.length === 0) {
      this.#reset();
      return;
    }
    if (++this.#frames > MAX_EVENTS) protocolError("event-count-limit-exceeded");
    const data = this.#data.join("\n");
    let payload: ControlObject | null;
    let type: string;
    if (data === "[DONE]") {
      payload = null;
      type = "done";
    } else {
      let parsed: ControlValue;
      try {
        parsed = parseControlFrame(new TextEncoder().encode(`${data}\n`)).value;
      } catch {
        protocolError("malformed-event-json");
      }
      if (!isObject(parsed)) protocolError("event-payload-not-object");
      payload = parsed;
      type = typeof parsed["object"] === "string" ? parsed["object"] : "chunk";
    }
    const event = freezeTree({
      type,
      sseEvent: this.#event,
      id: this.#id,
      data,
      raw: this.#frame,
      payload,
    });
    this.#reset();
    this.#stopped = this.#onEvent(event);
  }

  #reset(): void {
    this.#frame = "";
    this.#frameBytes = 0;
    this.#data = [];
    this.#event = null;
    this.#id = null;
  }
}

function failureBase(
  selection: PinnedSelection,
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "incomplete" | "cancelled",
  error: ChatCompletionsError,
): ChatCompletionsResult {
  return failure(selection, state, status, error);
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** Internal Chat Completions boundary; it never executes, stores, retries, or falls back. */
export async function requestChatCompletions(
  request: ChatCompletionsRequest,
  fetcher: typeof fetch = fetch,
): Promise<ChatCompletionsResult> {
  const selection = pinSelection(request.selection);
  const options = captureChatCompletionsOptions({
    ...(request.service === undefined ? {} : { service: request.service }),
    ...(request.thinking === undefined ? {} : { thinking: request.thinking }),
    ...(request.cerebras === undefined ? {} : { cerebras: request.cerebras }),
  });
  const body = requestBody(request.body, selection, options);
  const signal = request.signal;
  const state: StreamState = {
    selection,
    options,
    projectProgress: createSafeProgress(selection.apiKey, request.onProgress),
    events: [],
    textParts: [],
    reasoningParts: [],
    calls: new Map(),
    textBytes: 0,
    reasoningBytes: 0,
    hasReasoning: false,
    usage: null,
  };
  if (signal?.aborted) {
    return failureBase(selection, state, "cancelled", { kind: "cancelled-before-send" });
  }

  let response: Response;
  try {
    const endpoint =
      options.service === "deepseek"
        ? DEEPSEEK_ENDPOINT
        : options.service === "cerebras"
          ? CEREBRAS_ENDPOINT
          : OPENAI_ENDPOINT;
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${selection.apiKey}`,
        accept: "text/event-stream",
        "content-type": "application/json",
      },
      body,
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    return failureBase(selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "request",
    });
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await cancelBody(response);
    return failureBase(selection, state, "rejected", { kind: "redirect", status: response.status });
  }
  if (!response.ok) {
    await cancelBody(response);
    if (response.status === 401 || response.status === 403) {
      return failureBase(selection, state, "rejected", {
        kind: "unauthorized",
        status: response.status,
      });
    }
    if (response.status === 429) {
      return failureBase(selection, state, "rejected", {
        kind: "rate-limited",
        status: response.status,
      });
    }
    if (response.status === 408 || response.status >= 500) {
      return failureBase(selection, state, "unknown", { kind: "http", status: response.status });
    }
    return failureBase(selection, state, "rejected", { kind: "http", status: response.status });
  }
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "text/event-stream"
  ) {
    await cancelBody(response);
    return failureBase(selection, state, "unknown", {
      kind: "protocol",
      reason: "unexpected-content-type",
    });
  }
  if (!response.body) {
    return failureBase(selection, state, "unknown", {
      kind: "protocol",
      reason: "missing-stream-body",
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let terminal: ChatCompletionsResult | undefined;
  let receivedBytes = 0;
  let ended = false;
  const parser = new SseParser({
    onEvent: (event) => {
      terminal = processEvent(state, event);
      return terminal !== undefined;
    },
  });

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        ended = true;
        parser.feed(decoder.decode());
        parser.finish();
        return (
          terminal ??
          failureBase(selection, state, "unknown", { kind: "transport", phase: "stream" })
        );
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      parser.feed(decoder.decode(next.value, { stream: true }));
      if (terminal) return terminal;
    }
  } catch (error) {
    if (error instanceof ChatCompletionsProtocolError) {
      return failureBase(selection, state, "unknown", { kind: "protocol", reason: error.reason });
    }
    return failureBase(selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
