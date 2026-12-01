import { SIMPLE_CHAT_SERVICES } from "../providers/_dialects/simple-services.ts";
import type {
  ChatCompletionsService,
  CapturedChatCompletionsOptions,
} from "../providers/_dialects/chat-completions-request.ts";
import { contextUnavailable } from "./request-records.ts";
import { createHash } from "node:crypto";
import {
  type ResponsesSelection,
  type MetaResponsesOptions,
  captureAzureResponsesResourceHost,
} from "../providers/_dialects/responses.ts";

export type NativeProviderFamily =
  | "responses"
  | "xai-responses"
  | "azure-responses"
  | "messages"
  | "generate-content"
  | "chat-completions"
  | "bedrock-converse";

export type ProviderRequestPhase = "initial" | "continuation" | "loop-round";

export const PROVIDER_IDS: Readonly<Record<NativeProviderFamily, string>> = Object.freeze({
  responses: "openai-responses",
  "xai-responses": "xai-responses",
  "azure-responses": "azure-responses",
  messages: "anthropic-messages",
  "generate-content": "google-generate-content",
  "chat-completions": "openai-chat-completions",
  "bedrock-converse": "bedrock-converse",
});

const META_RESPONSES_PROVIDER_ID_PREFIX = "meta-responses:";

const AZURE_RESPONSES_PROVIDER_ID_PREFIX = "azure-responses:";

const BEDROCK_CONVERSE_PROVIDER_ID_PREFIX = "bedrock-converse:";

export const PROVIDER_INTENT_KINDS: Readonly<Record<NativeProviderFamily, string>> = Object.freeze({
  responses: "responses-file-turn",
  "xai-responses": "xai-responses-file-turn",
  "azure-responses": "azure-responses-file-turn",
  messages: "messages-file-turn",
  "generate-content": "generate-content-file-turn",
  "chat-completions": "chat-completions-file-turn",
  "bedrock-converse": "bedrock-converse-file-turn",
});

/** Services whose binding id carries a fingerprint of the settings that change what is sent. */
const FINGERPRINTED_CHAT_SERVICES: ReadonlySet<string> = new Set([
  "local",
  "openrouter",
  "venice",
  "coreweave",
  "novita",
  "moonshot",
]);

/** Every Chat Completions service: the fixed list plus each host the simple-service table serves. */
const CHAT_COMPLETIONS_SERVICES: ReadonlySet<string> = new Set([
  ...FINGERPRINTED_CHAT_SERVICES,
  "openai",
  "siliconflow-cn",
  "deepseek",
  "stepfun",
  "gmi-cloud",
  "mistral",
  "nvidia",
  "deepinfra",
  "together",
  "cerebras",
  "groq",
  "fireworks",
  ...Object.keys(SIMPLE_CHAT_SERVICES),
]);

const CHAT_COMPLETIONS_ID = /^(.+)-chat-completions(?::[a-f0-9]{64})?$/u;

export function isChatCompletionsProviderId(id: string): boolean {
  const service = CHAT_COMPLETIONS_ID.exec(id)?.[1];
  return (
    service !== undefined &&
    CHAT_COMPLETIONS_SERVICES.has(service) &&
    FINGERPRINTED_CHAT_SERVICES.has(service) === id.includes(":")
  );
}

/** The settings that make two bindings of one service different; undefined for a fixed id. */
function chatBindingParts(
  service: ChatCompletionsService,
  model: string | undefined,
  options: CapturedChatCompletionsOptions | undefined,
): unknown[] | undefined {
  if (!FINGERPRINTED_CHAT_SERVICES.has(service)) return undefined;
  if (!model || options?.service !== service) throw contextUnavailable();
  switch (options.service) {
    case "local":
      return [
        model,
        options.local.endpoint,
        options.local.capabilities,
        options.local.responseMode,
        // Added settings join the fingerprint only when set, so existing accounts keep their id.
        ...(options.local.keyed === true ? ["keyed"] : []),
        ...(options.local.usage === true ? ["usage"] : []),
      ];
    case "openrouter":
      return [
        model,
        options.openrouter.only,
        options.openrouter.dataCollection,
        options.openrouter.allowFallbacks,
      ];
    case "venice":
      return [model, options.venice.includeSystemPrompt];
    case "coreweave":
      return [model, options.coreweave.team, options.coreweave.project];
    case "novita":
      return [model, options.novita.maxOutputTokens];
    case "moonshot":
      return [
        model,
        options.moonshot.reasoningEffort ?? null,
        options.moonshot.thinking ?? null,
        options.moonshot.maxCompletionTokens,
        options.moonshot.responseMode,
        options.moonshot.cacheWriteTtl,
      ];
    default:
      throw contextUnavailable();
  }
}

export function chatProviderIdFor(
  service: ChatCompletionsService,
  model: string | undefined,
  options: CapturedChatCompletionsOptions | undefined,
): string {
  const parts = chatBindingParts(service, model, options);
  if (parts === undefined) return `${service}-chat-completions`;
  const fingerprint = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${service}-chat-completions:${fingerprint}`;
}

export function providerIdFor(
  provider: NativeProviderFamily,
  service?: ChatCompletionsService,
  model?: string,
  options?: CapturedChatCompletionsOptions,
  responsesService?: ResponsesSelection["service"],
  metaOptions?: MetaResponsesOptions,
  azureResourceHost?: string,
  bedrockRegion?: string,
  bedrockMaxOutputTokens?: number,
): string {
  if (provider === "bedrock-converse") {
    if (
      !model ||
      typeof bedrockRegion !== "string" ||
      bedrockRegion.length === 0 ||
      typeof bedrockMaxOutputTokens !== "number" ||
      !Number.isSafeInteger(bedrockMaxOutputTokens) ||
      bedrockMaxOutputTokens < 1 ||
      service !== undefined ||
      options !== undefined ||
      responsesService !== undefined ||
      metaOptions !== undefined ||
      azureResourceHost !== undefined
    ) {
      throw contextUnavailable();
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([bedrockRegion, model, bedrockMaxOutputTokens]))
      .digest("hex");
    return `${BEDROCK_CONVERSE_PROVIDER_ID_PREFIX}${fingerprint}`;
  }
  if (bedrockRegion !== undefined || bedrockMaxOutputTokens !== undefined) {
    throw contextUnavailable();
  }
  if (provider === "azure-responses") {
    if (
      responsesService !== "azure" ||
      !model ||
      azureResourceHost === undefined ||
      metaOptions !== undefined
    ) {
      throw contextUnavailable();
    }
    const resourceHost = captureAzureResponsesResourceHost(azureResourceHost);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([model, resourceHost]))
      .digest("hex");
    return `${AZURE_RESPONSES_PROVIDER_ID_PREFIX}${fingerprint}`;
  }
  if (responsesService === "azure" || azureResourceHost !== undefined) throw contextUnavailable();
  if (provider === "responses" && responsesService === "meta") {
    if (!model) throw contextUnavailable();
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          model,
          metaOptions?.reasoning?.effort ?? null,
          metaOptions?.maxOutputTokens ?? null,
          metaOptions?.promptCacheRetention ?? null,
        ]),
      )
      .digest("hex");
    return `${META_RESPONSES_PROVIDER_ID_PREFIX}${fingerprint}`;
  }
  if (provider === "xai-responses") return PROVIDER_IDS[provider];
  if (provider !== "chat-completions") return PROVIDER_IDS[provider];
  if (service !== undefined) return chatProviderIdFor(service, model, options);
  return PROVIDER_IDS[provider];
}
