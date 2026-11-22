import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import {
  isAlibabaService,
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
}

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

function captureMoonshotSettings(value: unknown): MoonshotChatCompletionsSettings {
  if (
    value === undefined ||
    value === null ||
    typeof value !== "object" ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError("Moonshot requires explicit model, response, cache, and token settings");
  }
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(
      (key) =>
        key !== "reasoningEffort" &&
        key !== "thinking" &&
        key !== "maxCompletionTokens" &&
        key !== "responseMode" &&
        key !== "cacheWriteTtl",
    ) ||
    !["maxCompletionTokens", "responseMode", "cacheWriteTtl"].every((key) => keys.includes(key))
  ) {
    throw new TypeError("Moonshot settings contain unsupported or missing fields");
  }
  const values = new Map<string, unknown>();
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("Moonshot settings must contain data values");
    }
    values.set(key as string, descriptor.value);
  }
  const reasoningEffort = values.get("reasoningEffort");
  const rawThinking = values.get("thinking");
  if (
    (reasoningEffort === undefined) === (rawThinking === undefined) ||
    (reasoningEffort !== undefined &&
      reasoningEffort !== "low" &&
      reasoningEffort !== "high" &&
      reasoningEffort !== "max")
  ) {
    throw new TypeError("Moonshot requires exactly one documented reasoning control");
  }

  let thinking: MoonshotChatCompletionsSettings["thinking"];
  if (rawThinking !== undefined) {
    if (
      rawThinking === null ||
      typeof rawThinking !== "object" ||
      (Object.getPrototypeOf(rawThinking) !== Object.prototype &&
        Object.getPrototypeOf(rawThinking) !== null)
    ) {
      throw new TypeError("Moonshot thinking settings must be a plain object");
    }
    const thinkingKeys = Reflect.ownKeys(rawThinking);
    if (thinkingKeys.length !== 2 || thinkingKeys.some((key) => key !== "type" && key !== "keep")) {
      throw new TypeError("Moonshot thinking settings require type and keep");
    }
    const thinkingValues = new Map<string, unknown>();
    for (const key of thinkingKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawThinking, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("Moonshot thinking settings must contain data values");
      }
      thinkingValues.set(key as string, descriptor.value);
    }
    const type = thinkingValues.get("type");
    const keep = thinkingValues.get("keep");
    if ((type !== "enabled" && type !== "disabled") || (keep !== null && keep !== "all")) {
      throw new TypeError("Moonshot thinking settings are unsupported");
    }
    thinking = Object.freeze({ type, keep });
  }

  const maxCompletionTokens = values.get("maxCompletionTokens");
  if (
    typeof maxCompletionTokens !== "number" ||
    !Number.isSafeInteger(maxCompletionTokens) ||
    maxCompletionTokens < 1 ||
    maxCompletionTokens > 1_048_576
  ) {
    throw new TypeError("Moonshot maxCompletionTokens must be a positive bounded integer");
  }
  const responseMode = values.get("responseMode");
  if (responseMode !== "json" && responseMode !== "sse") {
    throw new TypeError("Moonshot responseMode must be json or sse");
  }
  const cacheWriteTtl = values.get("cacheWriteTtl");
  if (cacheWriteTtl !== "5m" && cacheWriteTtl !== "1h") {
    throw new TypeError("Moonshot cacheWriteTtl must be 5m or 1h");
  }
  return Object.freeze({
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    ...(thinking === undefined ? {} : { thinking }),
    maxCompletionTokens,
    responseMode,
    cacheWriteTtl,
  });
}

export function captureChatCompletionsOptions(
  options: ChatCompletionsOptions = {},
  model?: string,
): CapturedChatCompletionsOptions {
  if (
    options === null ||
    typeof options !== "object" ||
    (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)
  ) {
    throw new TypeError("chat completions options must be a plain object");
  }
  const optionKeys = Reflect.ownKeys(options);
  if (
    optionKeys.some(
      (key) =>
        key !== "service" &&
        key !== "local" &&
        key !== "thinking" &&
        key !== "cerebras" &&
        key !== "groq" &&
        key !== "fireworks" &&
        key !== "openrouter" &&
        key !== "venice" &&
        key !== "coreweave" &&
        key !== "novita" &&
        key !== "moonshot",
    )
  ) {
    throw new TypeError("chat completions options contain an unsupported field");
  }
  for (const key of optionKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("chat completions options must contain data values");
    }
  }
  const service = options.service === undefined ? "openai" : options.service;
  if (
    service !== "local" &&
    service !== "openai" &&
    service !== "stepfun" &&
    service !== "gmi-cloud" &&
    service !== "siliconflow-cn" &&
    service !== "mistral" &&
    service !== "nvidia" &&
    service !== "deepinfra" &&
    service !== "together" &&
    service !== "deepseek" &&
    service !== "cerebras" &&
    service !== "groq" &&
    service !== "fireworks" &&
    service !== "venice" &&
    service !== "coreweave" &&
    service !== "novita" &&
    service !== "moonshot" &&
    service !== "openrouter" &&
    !isSimpleChatService(service)
  ) {
    throw new TypeError("chat completions service is unsupported");
  }
  if (service !== "local" && options.local !== undefined) {
    throw new TypeError("local endpoint settings require the local service");
  }
  if (service !== "openrouter" && options.openrouter !== undefined) {
    throw new TypeError("OpenRouter routing choices require the OpenRouter service");
  }
  if (service !== "venice" && options.venice !== undefined) {
    throw new TypeError("Venice system-prompt choice requires the Venice service");
  }
  if (service !== "coreweave" && options.coreweave !== undefined) {
    throw new TypeError("CoreWeave team and project require the CoreWeave service");
  }
  if (service !== "novita" && options.novita !== undefined) {
    throw new TypeError("Novita output token settings require the Novita service");
  }
  if (service !== "moonshot" && options.moonshot !== undefined) {
    throw new TypeError("Moonshot request settings require the Moonshot service");
  }
  if (service === "coreweave") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("CoreWeave reasoning controls are unsupported");
    }
    const rawCoreWeave = options.coreweave;
    if (
      rawCoreWeave === undefined ||
      rawCoreWeave === null ||
      typeof rawCoreWeave !== "object" ||
      (Object.getPrototypeOf(rawCoreWeave) !== Object.prototype &&
        Object.getPrototypeOf(rawCoreWeave) !== null)
    ) {
      throw new TypeError("CoreWeave requires an explicit team and project");
    }
    const coreWeaveKeys = Reflect.ownKeys(rawCoreWeave);
    if (
      coreWeaveKeys.length !== 2 ||
      coreWeaveKeys.some((key) => key !== "team" && key !== "project")
    ) {
      throw new TypeError("CoreWeave team and project choices contain unsupported fields");
    }
    const values = new Map<string, unknown>();
    for (const key of coreWeaveKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawCoreWeave, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("CoreWeave team and project choices must contain data values");
      }
      values.set(key as string, descriptor.value);
    }
    const team = text(values.get("team"), "CoreWeave team", 128);
    const project = text(values.get("project"), "CoreWeave project", 128);
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(team) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(project)
    ) {
      throw new TypeError("CoreWeave team and project must be unambiguous header segments");
    }
    return Object.freeze({
      service,
      coreweave: Object.freeze({ team, project }),
    });
  }
  if (service === "novita") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("Novita reasoning controls are unsupported");
    }
    const rawNovita = options.novita;
    if (
      rawNovita === undefined ||
      rawNovita === null ||
      typeof rawNovita !== "object" ||
      (Object.getPrototypeOf(rawNovita) !== Object.prototype &&
        Object.getPrototypeOf(rawNovita) !== null)
    ) {
      throw new TypeError("Novita requires an explicit maximum output token limit");
    }
    const novitaKeys = Reflect.ownKeys(rawNovita);
    if (novitaKeys.length !== 1 || novitaKeys[0] !== "maxOutputTokens") {
      throw new TypeError("Novita output token settings contain unsupported fields");
    }
    const descriptor = Object.getOwnPropertyDescriptor(rawNovita, "maxOutputTokens");
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("Novita output token settings must contain data values");
    }
    const maxOutputTokens = descriptor.value;
    if (
      typeof maxOutputTokens !== "number" ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1
    ) {
      throw new TypeError("Novita maxOutputTokens must be a positive safe integer");
    }
    return Object.freeze({
      service,
      novita: Object.freeze({ maxOutputTokens }),
    });
  }
  if (service === "openrouter") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("OpenRouter reasoning controls are unsupported");
    }
    const rawOpenRouter = options.openrouter;
    if (
      rawOpenRouter === undefined ||
      rawOpenRouter === null ||
      typeof rawOpenRouter !== "object" ||
      (Object.getPrototypeOf(rawOpenRouter) !== Object.prototype &&
        Object.getPrototypeOf(rawOpenRouter) !== null)
    ) {
      throw new TypeError("OpenRouter routing choices must be a plain object");
    }
    const openRouterKeys = Reflect.ownKeys(rawOpenRouter);
    if (
      openRouterKeys.some(
        (key) =>
          key !== "only" &&
          key !== "dataCollection" &&
          key !== "allowFallbacks" &&
          key !== "sort" &&
          key !== "requireParameters",
      ) ||
      !openRouterKeys.includes("dataCollection") ||
      !openRouterKeys.includes("allowFallbacks")
    ) {
      throw new TypeError("OpenRouter routing choices require dataCollection and allowFallbacks");
    }
    for (const key of openRouterKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawOpenRouter, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("OpenRouter routing choices must contain data values");
      }
    }
    const rawOnly = rawOpenRouter.only;
    let only: string[] | undefined;
    if (openRouterKeys.includes("only")) {
      if (
        !Array.isArray(rawOnly) ||
        Object.getPrototypeOf(rawOnly) !== Array.prototype ||
        rawOnly.length === 0 ||
        rawOnly.length > 128 ||
        Reflect.ownKeys(rawOnly).length !== rawOnly.length + 1
      ) {
        throw new TypeError("OpenRouter only must be a non-empty provider-slug list");
      }
      only = [];
      const seenProviders = new Set<string>();
      for (let index = 0; index < rawOnly.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(rawOnly, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
          throw new TypeError("OpenRouter only must contain provider-slug data values");
        }
        const slug = descriptor.value;
        if (
          typeof slug !== "string" ||
          slug.length > 128 ||
          !/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?$/u.test(slug) ||
          seenProviders.has(slug)
        ) {
          throw new TypeError("OpenRouter only contains an invalid or duplicate provider slug");
        }
        seenProviders.add(slug);
        only.push(slug);
      }
    }
    if (rawOpenRouter.dataCollection !== "allow" && rawOpenRouter.dataCollection !== "deny") {
      throw new TypeError("OpenRouter dataCollection must be allow or deny");
    }
    if (typeof rawOpenRouter.allowFallbacks !== "boolean") {
      throw new TypeError("OpenRouter allowFallbacks must be an explicit boolean");
    }
    const sort = rawOpenRouter.sort;
    if (sort !== undefined && sort !== "price" && sort !== "throughput" && sort !== "latency") {
      throw new TypeError("OpenRouter sort must be price, throughput, or latency");
    }
    const requireParameters = rawOpenRouter.requireParameters;
    if (requireParameters !== undefined && typeof requireParameters !== "boolean") {
      throw new TypeError("OpenRouter requireParameters must be a boolean");
    }
    const selectedModel = model === undefined ? undefined : text(model, "model");
    if (selectedModel?.startsWith("openrouter/")) {
      throw new TypeError("OpenRouter router model aliases are unsupported");
    }
    if (selectedModel?.endsWith(":online")) {
      throw new TypeError("OpenRouter online model variants are unsupported");
    }
    return Object.freeze({
      service,
      openrouter: Object.freeze({
        ...(only === undefined ? {} : { only: Object.freeze(only) }),
        dataCollection: rawOpenRouter.dataCollection,
        allowFallbacks: rawOpenRouter.allowFallbacks,
        ...(sort === undefined ? {} : { sort }),
        ...(requireParameters === undefined ? {} : { requireParameters }),
      }),
    });
  }
  if (service === "venice") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("Venice reasoning controls are unsupported");
    }
    const rawVenice = options.venice;
    if (
      rawVenice === undefined ||
      rawVenice === null ||
      typeof rawVenice !== "object" ||
      (Object.getPrototypeOf(rawVenice) !== Object.prototype &&
        Object.getPrototypeOf(rawVenice) !== null)
    ) {
      throw new TypeError("Venice requires an explicit system-prompt choice");
    }
    const veniceKeys = Reflect.ownKeys(rawVenice);
    if (veniceKeys.length !== 1 || veniceKeys[0] !== "includeSystemPrompt") {
      throw new TypeError("Venice system-prompt choice contains an unsupported field");
    }
    const descriptor = Object.getOwnPropertyDescriptor(rawVenice, "includeSystemPrompt");
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("Venice system-prompt choice must be a data value");
    }
    if (typeof descriptor.value !== "boolean") {
      throw new TypeError("Venice system-prompt choice must be an explicit boolean");
    }
    const selectedModel = model === undefined ? undefined : text(model, "model");
    if (selectedModel !== undefined) validateVeniceModel(selectedModel);
    return Object.freeze({
      service,
      venice: Object.freeze({ includeSystemPrompt: descriptor.value }),
    });
  }
  if (service === "local") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("local Chat Completions does not support reasoning controls");
    }
    const rawLocal = options.local;
    if (
      rawLocal === undefined ||
      rawLocal === null ||
      typeof rawLocal !== "object" ||
      (Object.getPrototypeOf(rawLocal) !== Object.prototype &&
        Object.getPrototypeOf(rawLocal) !== null)
    ) {
      throw new TypeError("local Chat Completions requires an explicit endpoint and capabilities");
    }
    const localKeys = Reflect.ownKeys(rawLocal);
    if (
      localKeys.some(
        (key) =>
          key !== "endpoint" &&
          key !== "capabilities" &&
          key !== "responseMode" &&
          key !== "keyed" &&
          key !== "usage",
      ) ||
      !["endpoint", "capabilities"].every((key) => localKeys.includes(key))
    ) {
      throw new TypeError("local Chat Completions settings contain unsupported fields");
    }
    const values = new Map<string, unknown>();
    for (const key of localKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawLocal, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("local Chat Completions settings must contain data values");
      }
      values.set(key as string, descriptor.value);
    }
    const endpoint = captureLocalEndpoint(values.get("endpoint"));
    const capabilities = values.get("capabilities");
    if (capabilities !== "functions" && capabilities !== "none") {
      throw new TypeError("local Chat Completions capabilities must be functions or none");
    }
    const responseMode = localKeys.includes("responseMode") ? values.get("responseMode") : "json";
    if (responseMode !== "json" && responseMode !== "sse") {
      throw new TypeError("local Chat Completions responseMode must be json or sse");
    }
    for (const flag of ["keyed", "usage"] as const)
      if (localKeys.includes(flag) && typeof values.get(flag) !== "boolean")
        throw new TypeError(`local Chat Completions ${flag} must be a boolean`);
    return Object.freeze({
      service,
      local: Object.freeze({
        endpoint,
        capabilities,
        responseMode,
        ...(values.get("keyed") === true ? { keyed: true as const } : {}),
        ...(values.get("usage") === true ? { usage: true as const } : {}),
      }),
    });
  }
  if (service === "moonshot") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("Moonshot settings require the Moonshot namespace");
    }
    return Object.freeze({ service, moonshot: captureMoonshotSettings(options.moonshot) });
  }
  if (
    service === "openai" ||
    service === "stepfun" ||
    service === "gmi-cloud" ||
    service === "siliconflow-cn" ||
    service === "together" ||
    service === "mistral" ||
    service === "nvidia" ||
    isSimpleChatService(service)
  ) {
    if (isAlibabaService(service) && options.thinking !== undefined) {
      const rawSwitch = options.thinking as unknown as Record<string, unknown> | null;
      if (
        rawSwitch === null ||
        typeof rawSwitch !== "object" ||
        Reflect.ownKeys(rawSwitch).length !== 1 ||
        typeof rawSwitch["enabled"] !== "boolean" ||
        options.cerebras !== undefined ||
        options.groq !== undefined ||
        options.fireworks !== undefined
      )
        throw new TypeError("Alibaba thinking takes only a boolean enabled switch");
      return Object.freeze({
        service,
        thinking: Object.freeze({ enabled: rawSwitch["enabled"] }),
      });
    }
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError(
        service === "gmi-cloud"
          ? "GMI Cloud reasoning controls are unsupported"
          : service === "siliconflow-cn"
            ? "SiliconFlow CN reasoning controls are unsupported"
            : service === "together"
              ? "Together reasoning controls are unsupported"
              : service === "mistral"
                ? "Mistral reasoning controls are unsupported"
                : service === "nvidia"
                  ? "NVIDIA hosted reasoning controls are unsupported"
                  : "service-specific reasoning options require their matching service",
      );
    }
    // The service union is wider than TypeScript distributes over, so name the member explicitly.
    return Object.freeze({ service } as CapturedChatCompletionsOptions);
  }

  if (service === "deepinfra") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("DeepInfra reasoning controls are unsupported");
    }
    return Object.freeze({ service });
  }

  if (service === "fireworks") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.groq !== undefined
    ) {
      throw new TypeError("Fireworks reasoning options require the Fireworks service");
    }
    const rawFireworks = options.fireworks;
    if (
      rawFireworks !== undefined &&
      (rawFireworks === null ||
        typeof rawFireworks !== "object" ||
        (Object.getPrototypeOf(rawFireworks) !== Object.prototype &&
          Object.getPrototypeOf(rawFireworks) !== null))
    ) {
      throw new TypeError("Fireworks reasoning options must be a plain object");
    }
    const fireworksKeys = rawFireworks === undefined ? [] : Reflect.ownKeys(rawFireworks);
    if (fireworksKeys.some((key) => key !== "reasoningEffort" && key !== "reasoningHistory")) {
      throw new TypeError("Fireworks reasoning options contain an unsupported field");
    }
    for (const key of fireworksKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawFireworks as object, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("Fireworks reasoning options must contain data values");
      }
    }
    const reasoningEffort = rawFireworks?.reasoningEffort;
    const reasoningHistory = rawFireworks?.reasoningHistory;
    if (
      reasoningEffort !== undefined &&
      reasoningEffort !== true &&
      reasoningEffort !== false &&
      reasoningEffort !== "none" &&
      reasoningEffort !== "low" &&
      reasoningEffort !== "medium" &&
      reasoningEffort !== "high" &&
      reasoningEffort !== "xhigh" &&
      reasoningEffort !== "max" &&
      reasoningEffort !== "adaptive" &&
      !(
        typeof reasoningEffort === "number" &&
        Number.isSafeInteger(reasoningEffort) &&
        reasoningEffort > 0
      )
    ) {
      throw new TypeError("Fireworks reasoning effort must be a documented value");
    }
    if (
      reasoningHistory !== undefined &&
      reasoningHistory !== null &&
      reasoningHistory !== "disabled" &&
      reasoningHistory !== "interleaved" &&
      reasoningHistory !== "preserved"
    ) {
      throw new TypeError(
        "Fireworks reasoning history must be disabled, interleaved, or preserved",
      );
    }
    return Object.freeze({
      service,
      fireworks: Object.freeze({
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        ...(reasoningHistory === undefined ? {} : { reasoningHistory }),
      }),
    });
  }

  if (service === "cerebras") {
    if (
      options.thinking !== undefined ||
      options.groq !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("service-specific reasoning options require their matching service");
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

  if (service === "groq") {
    if (
      options.thinking !== undefined ||
      options.cerebras !== undefined ||
      options.fireworks !== undefined
    ) {
      throw new TypeError("Groq reasoning options require the Groq service");
    }
    const rawGroq = options.groq;
    if (
      rawGroq !== undefined &&
      (rawGroq === null ||
        typeof rawGroq !== "object" ||
        (Object.getPrototypeOf(rawGroq) !== Object.prototype &&
          Object.getPrototypeOf(rawGroq) !== null))
    ) {
      throw new TypeError("Groq reasoning options must be a plain object");
    }
    const groqKeys = rawGroq === undefined ? [] : Reflect.ownKeys(rawGroq);
    if (
      groqKeys.some(
        (key) =>
          key !== "reasoningEffort" && key !== "reasoningFormat" && key !== "includeReasoning",
      )
    ) {
      throw new TypeError("Groq reasoning options contain an unsupported field");
    }
    for (const key of groqKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(rawGroq as object, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("Groq reasoning options must contain data values");
      }
    }
    const reasoningEffort = rawGroq?.reasoningEffort;
    const requestedReasoningFormat = rawGroq?.reasoningFormat;
    const includeReasoning = rawGroq?.includeReasoning;
    if (
      reasoningEffort !== undefined &&
      reasoningEffort !== "none" &&
      reasoningEffort !== "default" &&
      reasoningEffort !== "low" &&
      reasoningEffort !== "medium" &&
      reasoningEffort !== "high"
    ) {
      throw new TypeError("Groq reasoning effort is unsupported");
    }
    if (
      requestedReasoningFormat !== undefined &&
      requestedReasoningFormat !== "parsed" &&
      requestedReasoningFormat !== "hidden"
    ) {
      throw new TypeError("Groq reasoning format must be parsed or hidden");
    }
    if (includeReasoning !== undefined && typeof includeReasoning !== "boolean") {
      throw new TypeError("Groq include reasoning must be a boolean");
    }
    const reasoningFormat =
      requestedReasoningFormat === undefined && model === "qwen/qwen3.8-27b"
        ? "parsed"
        : requestedReasoningFormat;
    return Object.freeze({
      service,
      groq: Object.freeze({
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        ...(reasoningFormat === undefined ? {} : { reasoningFormat }),
        ...(includeReasoning === undefined ? {} : { includeReasoning }),
      }),
    });
  }

  if (options.cerebras !== undefined) {
    throw new TypeError("Cerebras reasoning options require the Cerebras service");
  }
  if (options.groq !== undefined) {
    throw new TypeError("Groq reasoning options require the Groq service");
  }
  if (options.fireworks !== undefined) {
    throw new TypeError("Fireworks reasoning options require the Fireworks service");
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

function captureLocalEndpoint(value: unknown): string {
  const endpoint = text(value, "local endpoint", 2048);
  const match =
    /^http:\/\/(127(?:\.(?:0|[1-9][0-9]{0,2})){3}|\[::1\]):([1-9][0-9]{0,4})(\/[^?#]*)$/u.exec(
      endpoint,
    );
  if (!match || endpoint.includes("\\")) {
    throw new TypeError(
      "local endpoint must be an explicit HTTP loopback URL with a port and path",
    );
  }
  const host = match[1];
  const port = Number(match[2]);
  if (
    !host ||
    !Number.isSafeInteger(port) ||
    port > 65_535 ||
    (host !== "[::1]" && host.split(".").some((octet) => Number(octet) > 255))
  ) {
    throw new TypeError(
      "local endpoint must be an explicit HTTP loopback URL with a port and path",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new TypeError(
      "local endpoint must be an explicit HTTP loopback URL with a port and path",
    );
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== host ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.port !== String(port) && !(port === 80 && parsed.port === ""))
  ) {
    throw new TypeError(
      "local endpoint must be an explicit HTTP loopback URL with a port and path",
    );
  }
  return `${parsed.protocol}//${host}:${port}${parsed.pathname}`;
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

function validateVeniceModel(model: string): void {
  if (model === "default" || model.includes(":")) {
    throw new TypeError("Venice requires an explicit model without feature suffixes");
  }
}

const MOONSHOT_K2_MODELS = new Set(["kimi-k2.6", "kimi-k2.7-code", "kimi-k2.7-code-highspeed"]);

export function moonshotThinkingEnabled(
  model: string,
  settings: MoonshotChatCompletionsSettings,
): boolean {
  return model !== "kimi-k2.6" || settings.thinking?.type === "enabled";
}

export function moonshotReasoningRequired(
  model: string,
  settings: MoonshotChatCompletionsSettings,
): boolean {
  return (
    model === "kimi-k2.7-code" ||
    model === "kimi-k2.7-code-highspeed" ||
    (model === "kimi-k2.6" && settings.thinking?.type === "enabled")
  );
}

function validateMoonshotSettingsForModel(
  model: string,
  settings: MoonshotChatCompletionsSettings,
): void {
  const maxCompletionTokens =
    model === "kimi-k3" ? 1_048_576 : MOONSHOT_K2_MODELS.has(model) ? 256_000 : undefined;
  if (maxCompletionTokens === undefined) {
    throw new TypeError("Moonshot model is unsupported by the documented API contract");
  }
  if (settings.maxCompletionTokens > maxCompletionTokens) {
    throw new TypeError("Moonshot maxCompletionTokens exceeds the selected model context limit");
  }
  if (model === "kimi-k3") {
    if (settings.reasoningEffort === undefined || settings.thinking !== undefined) {
      throw new TypeError("Moonshot kimi-k3 requires reasoningEffort and does not accept thinking");
    }
    return;
  }
  if (settings.reasoningEffort !== undefined || settings.thinking === undefined) {
    throw new TypeError(
      "Moonshot K2 models require explicit thinking settings, not reasoningEffort",
    );
  }
  if (model === "kimi-k2.6" && settings.thinking.type === "disabled") {
    if (settings.thinking.keep !== null) {
      throw new TypeError("Moonshot kimi-k2.6 disabled thinking cannot preserve reasoning history");
    }
    return;
  }
  if (
    model !== "kimi-k2.6" &&
    (settings.thinking.type !== "enabled" || settings.thinking.keep !== "all")
  ) {
    throw new TypeError("Moonshot kimi-k2.7-code requires enabled, preserved thinking");
  }
}

export function validateChatCompletionsOptionsForModel(
  model: string,
  options: CapturedChatCompletionsOptions,
): void {
  if (options.service === "openrouter") {
    const selectedModel = text(model, "model");
    if (selectedModel.startsWith("openrouter/")) {
      throw new TypeError("OpenRouter router model aliases are unsupported");
    }
    if (selectedModel.endsWith(":online")) {
      throw new TypeError("OpenRouter online model variants are unsupported");
    }
  }
  if (options.service === "cerebras") {
    cerebrasRequestSettings(text(model, "model"), options.cerebras);
  }
  if (options.service === "groq") groqRequestSettings(text(model, "model"), options.groq);
  if (options.service === "venice") validateVeniceModel(text(model, "model"));
  if (options.service === "moonshot") {
    validateMoonshotSettingsForModel(text(model, "model"), options.moonshot);
  }
}

function groqRequestSettings(model: string, settings: GroqChatCompletionsSettings): ControlObject {
  const effort = settings.reasoningEffort;
  if (model === "qwen/qwen3.8-27b") {
    if (settings.includeReasoning !== undefined) {
      throw new TypeError("Groq includeReasoning is supported only by GPT-OSS models");
    }
    if (
      settings.reasoningFormat !== undefined &&
      settings.reasoningFormat !== "parsed" &&
      settings.reasoningFormat !== "hidden"
    ) {
      throw new TypeError("Groq reasoning format must be parsed or hidden");
    }
    return {
      reasoning_format:
        settings.reasoningFormat === undefined ? "parsed" : settings.reasoningFormat,
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    };
  }
  if (model === "openai/gpt-oss-20b" || model === "openai/gpt-oss-120b") {
    if (settings.reasoningFormat !== undefined) {
      throw new TypeError("Groq reasoningFormat is supported only by qwen/qwen3.8-27b");
    }
    if (effort === "none" || effort === "default") {
      throw new TypeError("Groq GPT-OSS reasoning effort must be low, medium, or high");
    }
    return {
      ...(settings.includeReasoning === undefined
        ? {}
        : { include_reasoning: settings.includeReasoning }),
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    };
  }
  throw new TypeError("Groq model is unsupported by the documented reasoning contract");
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
          reasoning_effort: options.thinking.enabled ? options.thinking.effort : "none",
        }
      : {}),
    ...(options.service === "novita" ? { max_tokens: options.novita.maxOutputTokens } : {}),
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

function supportedMessage(
  value: ControlValue,
  options: CapturedChatCompletionsOptions,
  model: string,
): boolean {
  if (!isObject(value)) return false;
  const service = options.service;
  const role = value["role"];
  if (role === "system" || role === "user") {
    return Object.keys(value).length === 2 && typeof value["content"] === "string";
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

const OPENROUTER_REASONING_FORMATS = new Set([
  "unknown",
  "openai-responses-v1",
  "azure-openai-responses-v1",
  "bedrock-openai-responses-v1",
  "bedrock-xai-responses-v1",
  "xai-responses-v1",
  "meta-responses-v1",
  "anthropic-claude-v1",
  "google-gemini-v1",
]);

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
      !Object.hasOwn(item, "id") ||
      (item["id"] !== null && typeof item["id"] !== "string") ||
      typeof item["format"] !== "string" ||
      !OPENROUTER_REASONING_FORMATS.has(item["format"]) ||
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
