import {
  isSimpleChatService,
  SIMPLE_CHAT_SERVICES,
  type SimpleChatService,
} from "./simple-services.ts";

/** Delta fields a service streams its reasoning in; the first is the one replayed in history. */
export function reasoningFieldsFor(service: ChatCompletionsService): readonly string[] {
  if (service === "deepseek" || service === "fireworks" || service === "moonshot")
    return ["reasoning_content"];
  if (service === "stepfun" || service === "cerebras" || service === "groq") return ["reasoning"];
  return isSimpleChatService(service) ? SIMPLE_CHAT_SERVICES[service].reasoningFields : [];
}

export const MAX_TOOL_CALLS = 128;

export interface ChatCompletionsSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

export type ChatCompletionsService =
  | "local"
  | "openai"
  | "openrouter"
  | "siliconflow-cn"
  | "mistral"
  | "nvidia"
  | "deepinfra"
  | "together"
  | "deepseek"
  | "cerebras"
  | "groq"
  | "fireworks"
  | "venice"
  | "coreweave"
  | "novita"
  | "moonshot"
  | "gmi-cloud"
  | "stepfun"
  | SimpleChatService;
export type DeepSeekReasoningEffort = "low" | "high" | "max";
export type MoonshotReasoningEffort = "low" | "high" | "max";
export type CerebrasReasoningEffort = "none" | "low" | "medium" | "high";
export type GroqReasoningEffort = "none" | "default" | "low" | "medium" | "high";
export type GroqReasoningFormat = "parsed" | "hidden";
export type FireworksReasoningEffort =
  | "none"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "adaptive"
  | boolean
  | number;
export type FireworksReasoningHistory = "disabled" | "interleaved" | "preserved";

export interface CerebrasChatCompletionsSettings {
  readonly reasoningEffort?: CerebrasReasoningEffort;
  readonly clearThinking?: boolean;
}

export interface GroqChatCompletionsSettings {
  readonly reasoningEffort?: GroqReasoningEffort;
  readonly reasoningFormat?: GroqReasoningFormat;
  readonly includeReasoning?: boolean;
}

export interface FireworksChatCompletionsSettings {
  readonly reasoningEffort?: FireworksReasoningEffort;
  readonly reasoningHistory?: FireworksReasoningHistory | null;
}

export interface OpenRouterChatCompletionsSettings {
  /** Restrict routing to these upstream providers; absent lets OpenRouter choose. */
  readonly only?: readonly string[];
  readonly dataCollection: "allow" | "deny";
  readonly allowFallbacks: boolean;
  /** Prefer the cheapest, fastest-throughput or lowest-latency upstream; absent keeps the default balance. */
  readonly sort?: "price" | "throughput" | "latency";
  /** Route only to upstreams that support every parameter sent (tools, response format). */
  readonly requireParameters?: boolean;
  /** Reply length cap sent as max_tokens; absent sends OPENROUTER_MAX_OUTPUT_TOKENS. */
  readonly maxOutputTokens?: number;
}

/**
 * Without max_tokens the router reserves credit for the model's whole output (often 128k
 * tokens), refusing keys with a modest credit limit; this is room enough for one agent turn.
 */
export const OPENROUTER_MAX_OUTPUT_TOKENS = 32_768;

/** Reply cap sent to DeepSeek, which counts reasoning tokens in it; room enough for one agent turn. */
export const DEEPSEEK_MAX_OUTPUT_TOKENS = 65_536;

export interface CoreWeaveChatCompletionsSettings {
  readonly team: string;
  readonly project: string;
}

export interface NovitaChatCompletionsSettings {
  readonly maxOutputTokens: number;
}

export interface MoonshotChatCompletionsSettings {
  readonly reasoningEffort?: MoonshotReasoningEffort;
  readonly thinking?: {
    readonly type: "enabled" | "disabled";
    readonly keep: null | "all";
  };
  readonly maxCompletionTokens: number;
  readonly responseMode: "json" | "sse";
  readonly cacheWriteTtl: "5m" | "1h";
}

interface VeniceChatCompletionsSettings {
  readonly includeSystemPrompt: boolean;
}

export interface ChatCompletionsOptions {
  readonly service?: ChatCompletionsService;
  readonly local?: LocalChatCompletionsSettings;
  readonly thinking?: {
    readonly enabled?: boolean;
    readonly effort?: DeepSeekReasoningEffort;
  };
  readonly cerebras?: CerebrasChatCompletionsSettings;
  readonly groq?: GroqChatCompletionsSettings;
  readonly fireworks?: FireworksChatCompletionsSettings;
  readonly openrouter?: OpenRouterChatCompletionsSettings;
  readonly venice?: VeniceChatCompletionsSettings;
  readonly coreweave?: CoreWeaveChatCompletionsSettings;
  readonly novita?: NovitaChatCompletionsSettings;
  readonly moonshot?: MoonshotChatCompletionsSettings;
}

export interface LocalChatCompletionsSettings {
  readonly endpoint: string;
  readonly capabilities: "functions" | "none";
  readonly responseMode?: "json" | "sse";
  /** The server may require a bearer key (for example vLLM with --api-key); an empty key sends none. */
  readonly keyed?: boolean;
  /** Ask for the final usage chunk of a streamed answer; only for servers that support it. */
  readonly usage?: boolean;
}

export type CapturedChatCompletionsOptions =
  | {
      readonly service: "local";
      readonly local: {
        readonly endpoint: string;
        readonly capabilities: "functions" | "none";
        readonly responseMode: "json" | "sse";
        readonly keyed?: true;
        readonly usage?: true;
      };
    }
  | { readonly service: "stepfun" }
  | { readonly service: "gmi-cloud" }
  | { readonly service: "openai" }
  | {
      readonly service: "openrouter";
      readonly openrouter: OpenRouterChatCompletionsSettings;
    }
  | { readonly service: "siliconflow-cn" }
  | { readonly service: SimpleChatService; readonly thinking?: { readonly enabled: boolean } }
  | { readonly service: "mistral" }
  | { readonly service: "nvidia" }
  | { readonly service: "deepinfra" }
  | { readonly service: "together" }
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
    }
  | {
      readonly service: "groq";
      readonly groq: GroqChatCompletionsSettings;
    }
  | {
      readonly service: "fireworks";
      readonly fireworks: FireworksChatCompletionsSettings;
    }
  | {
      readonly service: "venice";
      readonly venice: VeniceChatCompletionsSettings;
    }
  | {
      readonly service: "coreweave";
      readonly coreweave: CoreWeaveChatCompletionsSettings;
    }
  | { readonly service: "novita"; readonly novita: NovitaChatCompletionsSettings }
  | { readonly service: "moonshot"; readonly moonshot: MoonshotChatCompletionsSettings };
