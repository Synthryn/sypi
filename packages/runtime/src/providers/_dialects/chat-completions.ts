import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import type {
  CapturedChatCompletionsOptions,
  CerebrasChatCompletionsSettings,
  ChatCompletionsOptions,
  ChatCompletionsSelection,
  ChatCompletionsService,
  CoreWeaveChatCompletionsSettings,
  FireworksChatCompletionsSettings,
  GroqChatCompletionsSettings,
  LocalChatCompletionsSettings,
  MoonshotChatCompletionsSettings,
  NovitaChatCompletionsSettings,
  OpenRouterChatCompletionsSettings,
} from "./chat-completions-request.ts";
import { captureChatCompletionsOptions, text } from "./chat-completions-options.ts";
import { validateChatCompletionsOptionsForModel } from "./chat-completions-models.ts";
import { serializeChatCompletionsRequestBody } from "./chat-completions-body.ts";
import {
  isSimpleChatService,
  SIMPLE_CHAT_SERVICES,
  type SimpleChatService,
} from "./simple-services.ts";
import {
  ChatCompletionsProtocolError,
  MAX_STREAM_BYTES,
  type StreamState,
  protocolError,
} from "./chat-completions-protocol.ts";
import {
  SseParser,
  cancelBody,
  failureBase,
  localStreamProgress,
  processEvent,
} from "./chat-completions-stream.ts";
import { readCompletionJson } from "./chat-completions-completion.ts";

export { captureChatCompletionsOptions } from "./chat-completions-options.ts";
export { serializeChatCompletionsRequestBody } from "./chat-completions-body.ts";
export { validateChatCompletionsOptionsForModel } from "./chat-completions-models.ts";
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
  /** Gets the whole reasoning text so far; never shown to the person. */
  readonly onReasoning?: (text: string) => void;
  /** Fed each piece of tool-call input as it streams in; never shown to the person. */
  readonly onToolInput?: (text: string) => void;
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

export type ChatCompletionsError =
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

export interface ResultBase {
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

export interface PinnedSelection extends ChatCompletionsSelection {}

export interface MutableToolCall {
  readonly index: number;
  readonly nameParts: string[];
  readonly argumentParts: string[];
  nameBytes: number;
  argumentBytes: number;
  id?: string;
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

/** Whether `options` get the whole answer as one JSON body rather than a stream of deltas. */
export function answersWithJson(options: CapturedChatCompletionsOptions): boolean {
  return (
    (options.service === "local" && options.local.responseMode === "json") ||
    options.service === "siliconflow-cn" ||
    options.service === "openrouter" ||
    options.service === "venice" ||
    options.service === "coreweave" ||
    options.service === "novita" ||
    (options.service === "moonshot" && options.moonshot.responseMode === "json")
  );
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
  let body = requestBody(request.body, selection, options);
  // The router refuses (HTTP 402) a reply longer than the key's credit covers and names the length it
  // does cover; the request is sent once more asking for no more than that.
  const withinCredit =
    options.service === "openrouter"
      ? (affordable: number) =>
          requestBody(request.body, selection, {
            ...options,
            openrouter: { ...options.openrouter, maxOutputTokens: affordable },
          })
      : undefined;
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
    onReasoning: request.onReasoning,
    onToolInput: request.onToolInput,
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
  for (let attempt = 0; ; attempt++) {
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
    const affordable =
      attempt === 0 && withinCredit !== undefined && response.status === 402
        ? await affordableOutput(response)
        : undefined;
    if (affordable === undefined || withinCredit === undefined) break;
    await cancelBody(response);
    body = withinCredit(affordable);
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
  if (answersWithJson(options)) {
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

/** The reply length a refusal for want of credit says the key can pay for, when it says one. */
async function affordableOutput(response: Response): Promise<number | undefined> {
  const said = await response
    .clone()
    .text()
    .catch(() => "");
  const tokens = Number(/can only afford (\d+)/u.exec(said)?.[1]);
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}
