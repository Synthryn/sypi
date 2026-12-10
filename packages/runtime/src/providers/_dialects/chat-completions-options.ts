import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { isAlibabaService, isSimpleChatService } from "./simple-services.ts";
import type {
  CapturedChatCompletionsOptions,
  ChatCompletionsOptions,
  MoonshotChatCompletionsSettings,
} from "./chat-completions-request.ts";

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
          key !== "requireParameters" &&
          key !== "maxOutputTokens",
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
    const maxOutputTokens = rawOpenRouter.maxOutputTokens;
    if (
      maxOutputTokens !== undefined &&
      (typeof maxOutputTokens !== "number" ||
        !Number.isSafeInteger(maxOutputTokens) ||
        maxOutputTokens < 1)
    ) {
      throw new TypeError("OpenRouter maxOutputTokens must be a positive integer");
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
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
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
      const descriptor = Object.getOwnPropertyDescriptor(rawFireworks, key);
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
      const descriptor = Object.getOwnPropertyDescriptor(rawCerebras, key);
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
      const descriptor = Object.getOwnPropertyDescriptor(rawGroq, key);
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
    const descriptor = Object.getOwnPropertyDescriptor(rawThinking, key);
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

const LOCAL_ENDPOINT_MESSAGE =
  "local endpoint must be an explicit HTTP loopback URL with a port and path, or an HTTPS URL with a path (plain HTTP to another host is refused)";

/** An HTTPS address on any host; the account layer decides which hosts the user confirmed. */
function captureHttpsEndpoint(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new TypeError(LOCAL_ENDPOINT_MESSAGE);
  }
  if (
    !/^https:\/\/[^/?#\\@]+\/[^?#\\]*$/u.test(endpoint) ||
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new TypeError(LOCAL_ENDPOINT_MESSAGE);
  }
  return `https://${parsed.host}${parsed.pathname}`;
}

/** Whether a captured local endpoint is on the loopback interface (plain HTTP). */
export function isLoopbackEndpoint(endpoint: string): boolean {
  return endpoint.startsWith("http://");
}

export function captureLocalEndpoint(value: unknown): string {
  const endpoint = text(value, "local endpoint", 2048);
  if (endpoint.startsWith("https://")) return captureHttpsEndpoint(endpoint);
  const match =
    /^http:\/\/(127(?:\.(?:0|[1-9][0-9]{0,2})){3}|\[::1\]):([1-9][0-9]{0,4})(\/[^?#]*)$/u.exec(
      endpoint,
    );
  if (!match || endpoint.includes("\\")) {
    throw new TypeError(LOCAL_ENDPOINT_MESSAGE);
  }
  const host = match[1];
  const port = Number(match[2]);
  if (
    !host ||
    !Number.isSafeInteger(port) ||
    port > 65_535 ||
    (host !== "[::1]" && host.split(".").some((octet) => Number(octet) > 255))
  ) {
    throw new TypeError(LOCAL_ENDPOINT_MESSAGE);
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new TypeError(LOCAL_ENDPOINT_MESSAGE);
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
    throw new TypeError(LOCAL_ENDPOINT_MESSAGE);
  }
  return `${parsed.protocol}//${host}:${port}${parsed.pathname}`;
}

export function boundedJson(value: ControlValue): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("provider request must be JSON compatible");
  parseControlFrame(new TextEncoder().encode(`${json}\n`));
  return json;
}

export function validateVeniceModel(model: string): void {
  if (model === "default" || model.includes(":")) {
    throw new TypeError("Venice requires an explicit model without feature suffixes");
  }
}
