import { openAICompletionsApi } from "@synthryn/sypi-ai/compat";
import { kimiIdentityHeaders } from "./identity.js";
export const KIMI_BASE_URL = "https://api.kimi.com/coding/v1";
export const KIMI_API = "kimi-openai-completions";
export const KIMI_THINKING_LEVEL_MAP = {
  minimal: "low",
  low: "low",
  medium: "high",
  high: "high",
  xhigh: "max",
  max: "max",
};
export const K3_THINKING_LEVEL_MAP = {
  minimal: null,
  low: null,
  medium: null,
  high: null,
  xhigh: "max",
  max: "max",
};
export function kimiThinking(level, map) {
  if (level === undefined) return { type: "disabled" };
  const effort = map?.[level];
  return typeof effort === "string" ? { type: "enabled", effort } : { type: "enabled" };
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function buildStreamSimpleKimi(deps) {
  return (model, context, options) => {
    const wireModel = { ...model, api: "openai-completions" };
    const innerOnPayload = options?.onPayload;
    return deps.delegate(wireModel, context, {
      ...options,
      headers: {
        ...kimiIdentityHeaders(),
        ...options?.headers,
      },
      onPayload: async (payload, payloadModel) => {
        // A copy: the payload belongs to the caller, and the next handler in
        // the chain is entitled to see what it was given.
        let next = payload;
        if (isRecord(next)) {
          const copy = { ...next };
          delete copy["reasoning_effort"];
          copy["thinking"] = kimiThinking(options?.reasoning, model.thinkingLevelMap);
          next = copy;
        }
        if (innerOnPayload !== undefined) {
          const replaced = await innerOnPayload(next, payloadModel);
          if (replaced !== undefined) next = replaced;
        }
        return next;
      },
    });
  };
}
const COST_STANDARD = { input: 0.897, output: 3.724, cacheRead: 0.179, cacheWrite: 0.897 };
const COST_HIGH_SPEED = { input: 1.793, output: 7.448, cacheRead: 0.359, cacheWrite: 1.793 };
export const KIMI_MODELS = [
  {
    id: "kimi-for-coding",
    name: "Kimi For Coding",
    reasoning: true,
    thinkingLevelMap: KIMI_THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: COST_STANDARD,
    contextWindow: 262_144,
    maxTokens: 32_768,
  },
  {
    id: "kimi-for-coding-highspeed",
    name: "Kimi For Coding High Speed",
    reasoning: true,
    thinkingLevelMap: KIMI_THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: COST_HIGH_SPEED,
    contextWindow: 262_144,
    maxTokens: 32_768,
  },
  {
    id: "k3",
    name: "Kimi K3",
    reasoning: true,
    thinkingLevelMap: K3_THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: COST_STANDARD,
    contextWindow: 262_144,
    maxTokens: 32_768,
  },
];
export function kimiWireConfig() {
  return {
    name: "Kimi For Coding",
    baseUrl: KIMI_BASE_URL,
    apiKey: "$KIMI_API_KEY",
    api: KIMI_API,
    streamSimple: buildStreamSimpleKimi({
      // oxlint-disable-next-line typescript/unbound-method -- ProviderStreams methods are stateless closures
      delegate: openAICompletionsApi().streamSimple,
    }),
    models: KIMI_MODELS,
  };
}
