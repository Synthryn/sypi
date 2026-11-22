import { isDeepStrictEqual } from "node:util";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import {
  captureChatCompletionsOptions,
  cerebrasDefaultReasoning,
  reasoningFieldsFor,
  isObject,
  MAX_TOOL_CALLS,
  moonshotReasoningRequired,
  moonshotThinkingEnabled,
  object,
  serializeChatCompletionsRequestBody,
  supportedOpenRouterReasoningDetails,
  text,
  validateChatCompletionsOptionsForModel,
  type CapturedChatCompletionsOptions,
  type CerebrasChatCompletionsSettings,
  type ChatCompletionsOptions,
  type ChatCompletionsSelection,
  type ChatCompletionsService,
  type CoreWeaveChatCompletionsSettings,
  type FireworksChatCompletionsSettings,
  type GroqChatCompletionsSettings,
  type LocalChatCompletionsSettings,
  type MoonshotChatCompletionsSettings,
  type NovitaChatCompletionsSettings,
  type OpenRouterChatCompletionsSettings,
} from "./chat-completions-request.ts";

import {
  isAlibabaService,
  isSimpleChatService,
  SIMPLE_CHAT_SERVICES,
  type SimpleChatService,
} from "./simple-services.ts";

export {
  captureChatCompletionsOptions,
  serializeChatCompletionsRequestBody,
  validateChatCompletionsOptionsForModel,
} from "./chat-completions-request.ts";
export type {
  CapturedChatCompletionsOptions,
  CerebrasChatCompletionsSettings,
  CerebrasReasoningEffort,
  ChatCompletionsOptions,
  ChatCompletionsSelection,
  ChatCompletionsService,
  CoreWeaveChatCompletionsSettings,
  DeepSeekReasoningEffort,
  FireworksChatCompletionsSettings,
  FireworksReasoningEffort,
  FireworksReasoningHistory,
  GroqChatCompletionsSettings,
  LocalChatCompletionsSettings,
  GroqReasoningEffort,
  GroqReasoningFormat,
  MoonshotChatCompletionsSettings,
  MoonshotReasoningEffort,
  NovitaChatCompletionsSettings,
  OpenRouterChatCompletionsSettings,
} from "./chat-completions-request.ts";

const STEPFUN_ENDPOINT = "https://api.stepfun.ai/v1/chat/completions";
const GMI_CLOUD_ENDPOINT = "https://api.gmi-serving.com/v1/chat/completions";
const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";
const SILICONFLOW_CN_ENDPOINT = "https://api.siliconflow.cn/v1/chat/completions";
const MISTRAL_ENDPOINT = "https://api.mistral.ai/v1/chat/completions";
const NVIDIA_ENDPOINT = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEEPINFRA_ENDPOINT = "https://api.deepinfra.com/v1/openai/chat/completions";
const TOGETHER_ENDPOINT = "https://api.together.ai/v1/chat/completions";
const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
const CEREBRAS_ENDPOINT = "https://api.cerebras.ai/v1/chat/completions";
const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const FIREWORKS_ENDPOINT = "https://api.fireworks.ai/inference/v1/chat/completions";
const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const VENICE_ENDPOINT = "https://api.venice.ai/api/v1/chat/completions";
const COREWEAVE_ENDPOINT = "https://api.inference.wandb.ai/v1/chat/completions";
const NOVITA_ENDPOINT = "https://api.novita.ai/openai/v1/chat/completions";
const MOONSHOT_ENDPOINT = "https://api.moonshot.ai/v1/chat/completions";
const MAX_STREAM_BYTES = 4 * 1_048_576;
const MAX_EVENTS = 4096;
const MAX_TEXT_BYTES = 1_048_576;
const MAX_ARGUMENT_BYTES = 1_048_576;
const MAX_COMPLETION_JSON_BYTES = MAX_CONTROL_FRAME_BYTES - 1;

export interface ChatCompletionsRequest {
  readonly selection: ChatCompletionsSelection;
  readonly body: ControlObject;
  readonly service?: ChatCompletionsService;
  readonly local?: LocalChatCompletionsSettings;
  readonly thinking?: ChatCompletionsOptions["thinking"];
  readonly cerebras?: CerebrasChatCompletionsSettings;
  readonly groq?: GroqChatCompletionsSettings;
  readonly fireworks?: FireworksChatCompletionsSettings;
  readonly openrouter?: OpenRouterChatCompletionsSettings;
  readonly venice?: ChatCompletionsOptions["venice"];
  readonly coreweave?: CoreWeaveChatCompletionsSettings;
  readonly novita?: NovitaChatCompletionsSettings;
  readonly moonshot?: MoonshotChatCompletionsSettings;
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
    | "local-chat-completions"
    | "stepfun-chat-completions"
    | "gmi-cloud-chat-completions"
    | "openai-chat-completions"
    | "siliconflow-cn-chat-completions"
    | "mistral-chat-completions"
    | "nvidia-chat-completions"
    | "deepinfra-chat-completions"
    | "together-chat-completions"
    | "deepseek-chat-completions"
    | "cerebras-chat-completions"
    | "groq-chat-completions"
    | "fireworks-chat-completions"
    | "openrouter-chat-completions"
    | "venice-chat-completions"
    | "coreweave-chat-completions"
    | "novita-chat-completions"
    | "moonshot-chat-completions"
    | `${SimpleChatService}-chat-completions`;
  readonly accountId: string;
  readonly model: string;
  readonly text: string;
  readonly reasoningContent?: string | null;
  readonly reasoningDetails?: readonly ControlValue[];
  readonly reportedModel?: string;
  readonly openrouterMetadata?: ControlObject;
  readonly serviceTier?: string | null;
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

function pinSelection(
  selection: ChatCompletionsSelection,
  service: ChatCompletionsService,
  keyedLocal: boolean,
): PinnedSelection {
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
  const rawApiKey = selected("apiKey");
  const apiKey = service === "local" && rawApiKey === "" ? "" : text(rawApiKey, "API key", 8192);
  if (
    service === "local" && !keyedLocal
      ? apiKey !== ""
      : apiKey === ""
        ? service !== "local"
        : !/^[\x21-\x7e]+$/u.test(apiKey)
  ) {
    throw new TypeError(
      service === "local" && !keyedLocal
        ? "local Chat Completions must not use an API key"
        : "API key must be an ASCII bearer token",
    );
  }
  const accountId = text(selected("accountId"), "account identity");
  const model = text(selected("model"), "model");
  if (
    apiKey !== "" &&
    (reflectsSelectedCredential(accountId, apiKey) || reflectsSelectedCredential(model, apiKey))
  ) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({
    accountId,
    apiKey,
    model,
  });
}

function requestBody(
  body: ControlObject,
  selection: PinnedSelection,
  options: CapturedChatCompletionsOptions,
): string {
  const serialized = serializeChatCompletionsRequestBody(body, selection.model, options);
  if (selection.apiKey !== "" && reflectsSelectedCredential(serialized, selection.apiKey)) {
    throw new TypeError("chat completions request context contains the selected credential");
  }
  return serialized;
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
  hasNullReasoning: boolean;
  completionId?: string;
  reportedModel?: string;
  openrouterMetadata?: ControlObject;
  serviceTier?: string | null;
  reasoningDetails?: readonly ControlValue[];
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

function failure(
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

function toolCallIndex(state: StreamState, raw: Record<string, unknown>): number {
  if (raw["index"] !== undefined) return boundedIndex(raw["index"]);
  if (state.options.service !== "mistral") return boundedIndex(undefined);

  const id = raw["id"];
  const checkedId = requiredText(id, "malformed-tool-call-id");
  for (const call of state.calls.values()) {
    if (call.id === checkedId) return call.index;
  }
  return boundedIndex(state.calls.size);
}

function hasUnsupportedFields(
  value: Record<string, unknown>,
  supported: readonly string[],
): boolean {
  return Reflect.ownKeys(value).some((key) => typeof key !== "string" || !supported.includes(key));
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
  if (value === undefined) return;
  if (value === null) {
    if (state.options.service === "groq") state.hasNullReasoning = true;
    else if (state.options.service === "moonshot" || state.options.service === "stepfun") {
      protocolError("malformed-reasoning-content");
    }
    return;
  }
  if (
    reasoningFieldsFor(state.options.service).length === 0 ||
    (state.options.service === "deepseek" && !state.options.thinking.enabled) ||
    (isAlibabaService(state.options.service) &&
      "thinking" in state.options &&
      !(state.options.thinking?.enabled ?? true)) ||
    (state.options.service === "moonshot" &&
      !moonshotThinkingEnabled(state.selection.model, state.options.moonshot)) ||
    (state.options.service === "cerebras" &&
      cerebrasReasoningExpected(state.selection.model, state.options.cerebras) === false) ||
    (state.options.service === "groq" &&
      (state.options.groq.reasoningFormat === "hidden" ||
        state.options.groq.includeReasoning === false))
  ) {
    protocolError("unexpected-reasoning-content");
  }
  if (typeof value !== "string") protocolError("malformed-reasoning-content");
  state.reasoningBytes += bytes(value);
  if (state.reasoningBytes > MAX_TEXT_BYTES) protocolError("reasoning-content-limit-exceeded");
  state.reasoningParts.push(value);
  state.hasReasoning = true;
  if (
    state.selection.apiKey !== "" &&
    reflectsSelectedCredential(state.reasoningParts.join(""), state.selection.apiKey)
  ) {
    protocolError("credential-reflected-in-response");
  }
}

function validateStepFunUsage(
  value: ControlObject,
  previous: ControlObject | null | undefined,
): void {
  const counts = ["prompt_tokens", "completion_tokens", "total_tokens"] as const;
  const keys = [...counts, "cached_tokens"];
  if (Object.keys(value).some((key) => !keys.includes(key))) protocolError("malformed-usage");
  for (const key of keys) {
    const count = value[key];
    if (key === "cached_tokens" && count === undefined) {
      if (previous?.[key] !== undefined) protocolError("usage-mismatch");
      continue;
    }
    if (!Number.isSafeInteger(count) || typeof count !== "number" || count < 0) {
      protocolError("malformed-usage");
    }
    const prior = previous?.[key];
    if (typeof prior === "number" && count < prior) protocolError("usage-mismatch");
  }
  if (
    (value["prompt_tokens"] as number) + (value["completion_tokens"] as number) !==
      value["total_tokens"] ||
    (typeof value["cached_tokens"] === "number" &&
      value["cached_tokens"] > (value["prompt_tokens"] as number))
  )
    protocolError("malformed-usage");
}

function updateUsage(state: StreamState, ...values: readonly (ControlValue | undefined)[]): void {
  let usage: ControlObject | undefined;
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (!isObject(value)) protocolError("malformed-usage");
    if (state.options.service === "stepfun") {
      validateStepFunUsage(value, usage ?? state.usage);
      usage = value;
      continue;
    }
    if (
      (usage !== undefined && !isDeepStrictEqual(usage, value)) ||
      (state.usage !== null && !isDeepStrictEqual(state.usage, value))
    ) {
      protocolError("usage-mismatch");
    }
    usage = value;
  }
  if (usage !== undefined) state.usage = freezeTree(usage);
}

function appendToolDelta(state: StreamState, raw: ControlValue, indexesInDelta: Set<number>): void {
  if (!isObject(raw)) protocolError("malformed-tool-call-delta");
  const index = toolCallIndex(state, raw);
  if (state.options.service === "mistral") {
    if (indexesInDelta.has(index)) protocolError("duplicate-tool-call-index");
    indexesInDelta.add(index);
  }
  const continuation = state.calls.has(index);
  const acceptsNullContinuationMetadata =
    continuation && (state.options.service === "deepinfra" || state.options.service === "openai");
  let call = state.calls.get(index);
  if (!call) {
    if (state.calls.size >= MAX_TOOL_CALLS) protocolError("tool-call-count-limit-exceeded");
    call = { index, nameParts: [], argumentParts: [], nameBytes: 0, argumentBytes: 0 };
    state.calls.set(index, call);
  }

  const id = raw["id"];
  if (
    id !== undefined &&
    !((state.options.service === "cerebras" || acceptsNullContinuationMetadata) && id === null)
  ) {
    const checkedId = requiredText(id, "malformed-tool-call-id");
    if (call.id !== undefined && call.id !== checkedId) protocolError("tool-call-id-mismatch");
    call.id = checkedId;
  }
  if (
    raw["type"] !== undefined &&
    !(acceptsNullContinuationMetadata && raw["type"] === null) &&
    raw["type"] !== "function"
  ) {
    protocolError("unsupported-tool-call-type");
  }
  if (hasUnsupportedFields(raw, ["index", "id", "type", "function"])) {
    protocolError("unsupported-tool-call-field");
  }
  if (raw["function"] === undefined) return;
  const fn = object(raw["function"]);
  if (!fn) protocolError("malformed-function-delta");
  if (hasUnsupportedFields(fn, ["name", "arguments"])) {
    protocolError("unsupported-function-delta-field");
  }
  const name = fn["name"];
  if (
    name !== undefined &&
    !((state.options.service === "cerebras" || acceptsNullContinuationMetadata) && name === null)
  ) {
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

function reflectsCompletedCredential(value: unknown, credential: string): boolean {
  if (credential === "") return false;
  if (typeof value === "string") return reflectsSelectedCredential(value, credential);
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      reflectsSelectedCredential(key, credential) || reflectsCompletedCredential(child, credential),
  );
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
      if (reflectsCompletedCredential(parsed, state.selection.apiKey))
        protocolError("credential-reflected-in-response");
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
      : state.options.service === "moonshot"
        ? moonshotReasoningRequired(state.selection.model, state.options.moonshot)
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
  if (reflectsCompletedCredential(result, state.selection.apiKey))
    protocolError("credential-reflected-in-response");
  if (!state.projectProgress(result.text, true)) protocolError("credential-reflected-in-response");
  return Object.freeze({ ...result, status: "completed" });
}

function processEvent(
  state: StreamState,
  event: ChatCompletionsRawEvent,
): ChatCompletionsResult | undefined {
  if (
    state.options.service === "stepfun" &&
    reflectsCompletedCredential(event, state.selection.apiKey)
  ) {
    protocolError("credential-reflected-in-response");
  }
  state.events.push(freezeTree(event));
  if (event.payload === null) return finish(state);
  const chunk = event.payload;
  if (
    state.options.service === "mistral" &&
    hasUnsupportedFields(chunk, ["id", "object", "created", "model", "choices", "usage", "error"])
  ) {
    protocolError("unsupported-mistral-chunk-field");
  }
  if (chunk["error"] !== undefined) {
    return failure(state.selection, state, "failed", providerError(chunk["error"]));
  }
  if (
    state.options.service === "together" &&
    (Object.hasOwn(chunk, "reasoning") || Object.hasOwn(chunk, "reasoning_content"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  if (
    state.options.service === "nvidia" &&
    Object.keys(chunk).some((key) => key.startsWith("reasoning"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  let groqMetadata: ControlObject | undefined;
  if (state.options.service === "groq") {
    const rawGroqMetadata = chunk["x_groq"];
    if (rawGroqMetadata !== undefined) {
      if (!isObject(rawGroqMetadata)) protocolError("malformed-groq-metadata");
      groqMetadata = rawGroqMetadata;
      const error = groqMetadata["error"];
      if (error !== undefined && error !== null) {
        if (typeof error !== "string") protocolError("malformed-groq-stream-error");
        protocolError("groq-stream-stopped-early");
      }
    }
  }
  if (chunk["object"] !== "chat.completion.chunk") protocolError("unexpected-chunk-object");
  const id = requiredText(chunk["id"], "malformed-completion-id");
  if (state.completionId !== undefined && state.completionId !== id) {
    protocolError("completion-id-mismatch");
  }
  state.completionId = id;
  updateUsage(state, chunk["usage"], groqMetadata?.["usage"]);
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
  if (
    state.options.service === "mistral" &&
    hasUnsupportedFields(choice, ["index", "delta", "finish_reason", "logprobs"])
  ) {
    protocolError("unsupported-choice-field");
  }
  if (
    state.options.service === "together" &&
    (Object.hasOwn(choice, "reasoning") || Object.hasOwn(choice, "reasoning_content"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  if (
    state.options.service === "nvidia" &&
    Object.keys(choice).some((key) => key.startsWith("reasoning"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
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
    state.options.service === "nvidia" &&
    Object.keys(acceptedDelta).some((key) => key.startsWith("reasoning"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  if (
    Reflect.ownKeys(acceptedDelta).some(
      (key) =>
        key !== "role" &&
        key !== "content" &&
        key !== "tool_calls" &&
        !(typeof key === "string" && reasoningFieldsFor(state.options.service).includes(key)) &&
        !(
          state.options.service === "mistral" &&
          typeof key === "string" &&
          (key === "tool_call_id" || key === "index" || key === "metadata") &&
          acceptedDelta[key] === null
        ),
    )
  ) {
    protocolError("unsupported-choice-delta-field");
  }
  if (
    acceptedDelta["role"] !== undefined &&
    !(
      (state.options.service === "cerebras" || state.options.service === "mistral") &&
      acceptedDelta["role"] === null
    ) &&
    !(state.options.service === "stepfun" && acceptedDelta["role"] === "") &&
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
  if (state.options.service === "moonshot" && content === null) {
    protocolError("unsupported-message-content");
  }
  for (const field of reasoningFieldsFor(state.options.service)) {
    appendReasoningDelta(state, acceptedDelta[field]);
  }
  const toolCalls = acceptedDelta["tool_calls"];
  if (
    toolCalls !== undefined &&
    !(
      (state.options.service === "cerebras" || state.options.service === "mistral") &&
      toolCalls === null
    )
  ) {
    if (!Array.isArray(toolCalls) || toolCalls.length > MAX_TOOL_CALLS) {
      protocolError("malformed-tool-call-deltas");
    }
    const indexesInDelta = new Set<number>();
    for (const toolCall of toolCalls) appendToolDelta(state, toolCall, indexesInDelta);
  }
  if (
    reason !== undefined &&
    reason !== null &&
    !(state.options.service === "stepfun" && reason === "")
  ) {
    if (typeof reason !== "string") protocolError("malformed-finish-reason");
    state.finishReason = reason;
  }
  if (reflectsCompletedCredential(event, state.selection.apiKey))
    protocolError("credential-reflected-in-response");
  return undefined;
}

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
      ...(state.options.service === "openrouter" ? ["openrouter_metadata", "service_tier"] : []),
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
  } else if (state.options.service === "openrouter") {
    protocolError("missing-system-fingerprint");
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
    state.serviceTier = serviceTier as string | null;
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
      ...(state.options.service === "openrouter" ? ["reasoning_details"] : []),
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
  if (toolCalls !== undefined) {
    if (!Array.isArray(toolCalls) || toolCalls.length > MAX_TOOL_CALLS) {
      protocolError("malformed-tool-calls");
    }
    for (const [index, rawCall] of toolCalls.entries()) {
      const call = object(rawCall);
      if (
        !call ||
        Reflect.ownKeys(call).length !== 3 ||
        hasUnsupportedFields(call, ["id", "type", "function"]) ||
        call["type"] !== "function"
      ) {
        protocolError("malformed-tool-call");
      }
      appendToolDelta(state, { index, ...call }, new Set());
    }
  }
  const reason = choice["finish_reason"];
  if (typeof reason !== "string") protocolError("malformed-finish-reason");
  state.finishReason = reason;
  return finish(state);
}

async function readCompletionJson(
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

function localStreamProgress(onProgress?: (text: string) => void): (text: string) => boolean {
  let published = "";
  return (progressText) => {
    if (progressText.length <= published.length) return true;
    published = progressText;
    try {
      onProgress?.(progressText);
    } catch {
      // A presentation failure does not change the local provider outcome.
    }
    return true;
  };
}

/** Internal Chat Completions boundary; it never executes, stores, retries, or falls back. */
export async function requestChatCompletions(
  request: ChatCompletionsRequest,
  fetcher: typeof fetch = fetch,
): Promise<ChatCompletionsResult> {
  const options = captureChatCompletionsOptions({
    ...(request.service === undefined ? {} : { service: request.service }),
    ...(request.local === undefined ? {} : { local: request.local }),
    ...(request.thinking === undefined ? {} : { thinking: request.thinking }),
    ...(request.cerebras === undefined ? {} : { cerebras: request.cerebras }),
    ...(request.groq === undefined ? {} : { groq: request.groq }),
    ...(request.fireworks === undefined ? {} : { fireworks: request.fireworks }),
    ...(request.openrouter === undefined ? {} : { openrouter: request.openrouter }),
    ...(request.venice === undefined ? {} : { venice: request.venice }),
    ...(request.coreweave === undefined ? {} : { coreweave: request.coreweave }),
    ...(request.novita === undefined ? {} : { novita: request.novita }),
    ...(request.moonshot === undefined ? {} : { moonshot: request.moonshot }),
  });
  const selection = pinSelection(
    request.selection,
    options.service,
    options.service === "local" && options.local.keyed === true,
  );
  validateChatCompletionsOptionsForModel(selection.model, options);
  const body = requestBody(request.body, selection, options);
  const signal = request.signal;
  const state: StreamState = {
    selection,
    options,
    projectProgress:
      selection.apiKey === ""
        ? options.service === "local" && options.local.responseMode === "sse"
          ? localStreamProgress(request.onProgress)
          : () => true
        : createSafeProgress(selection.apiKey, request.onProgress),
    events: [],
    textParts: [],
    reasoningParts: [],
    calls: new Map(),
    textBytes: 0,
    reasoningBytes: 0,
    hasReasoning: false,
    hasNullReasoning: false,
    usage: null,
  };
  if (signal?.aborted) {
    return failureBase(selection, state, "cancelled", { kind: "cancelled-before-send" });
  }

  let response: Response;
  try {
    const endpoint =
      options.service === "stepfun"
        ? STEPFUN_ENDPOINT
        : options.service === "gmi-cloud"
          ? GMI_CLOUD_ENDPOINT
          : options.service === "siliconflow-cn"
            ? SILICONFLOW_CN_ENDPOINT
            : options.service === "deepseek"
              ? DEEPSEEK_ENDPOINT
              : options.service === "mistral"
                ? MISTRAL_ENDPOINT
                : options.service === "nvidia"
                  ? NVIDIA_ENDPOINT
                  : options.service === "deepinfra"
                    ? DEEPINFRA_ENDPOINT
                    : options.service === "together"
                      ? TOGETHER_ENDPOINT
                      : options.service === "cerebras"
                        ? CEREBRAS_ENDPOINT
                        : options.service === "groq"
                          ? GROQ_ENDPOINT
                          : options.service === "fireworks"
                            ? FIREWORKS_ENDPOINT
                            : options.service === "openrouter"
                              ? OPENROUTER_ENDPOINT
                              : options.service === "venice"
                                ? VENICE_ENDPOINT
                                : options.service === "coreweave"
                                  ? COREWEAVE_ENDPOINT
                                  : options.service === "novita"
                                    ? NOVITA_ENDPOINT
                                    : options.service === "moonshot"
                                      ? MOONSHOT_ENDPOINT
                                      : options.service === "local"
                                        ? options.local.endpoint
                                        : isSimpleChatService(options.service)
                                          ? SIMPLE_CHAT_SERVICES[options.service].endpoint
                                          : OPENAI_ENDPOINT;
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        ...(options.service === "local" && selection.apiKey === ""
          ? {}
          : { authorization: `Bearer ${selection.apiKey}` }),
        accept:
          options.service === "moonshot"
            ? options.moonshot.responseMode === "json"
              ? "application/json"
              : "text/event-stream"
            : options.service === "local"
              ? options.local.responseMode === "json"
                ? "application/json"
                : "text/event-stream"
              : options.service === "siliconflow-cn" ||
                  options.service === "openrouter" ||
                  options.service === "venice" ||
                  options.service === "coreweave" ||
                  options.service === "novita"
                ? "application/json"
                : "text/event-stream",
        "content-type": "application/json",
        ...(options.service === "coreweave"
          ? { "OpenAI-Project": `${options.coreweave.team}/${options.coreweave.project}` }
          : {}),
      },
      body,
      redirect: "manual",
      ...(options.service === "local" ? { credentials: "omit" as const } : {}),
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
    (options.service === "local" && options.local.responseMode === "json") ||
    options.service === "siliconflow-cn" ||
    options.service === "openrouter" ||
    options.service === "venice" ||
    options.service === "coreweave" ||
    options.service === "novita" ||
    (options.service === "moonshot" && options.moonshot.responseMode === "json")
  ) {
    return readCompletionJson(response, state, signal);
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
