import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Api,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type ThinkingLevel,
  type ThinkingLevelMap,
  openAICompletionsApi,
} from "@synthryn/sypi-ai/compat";

import { kimiIdentityHeaders } from "./identity.ts";

export const KIMI_BASE_URL = "https://api.kimi.com/coding/v1";
export const KIMI_API = "kimi-openai-completions";

export const KIMI_THINKING_LEVEL_MAP = {
  minimal: "low",
  low: "low",
  medium: "high",
  high: "high",
  xhigh: "max",
  max: "max",
} as const satisfies ThinkingLevelMap;

export const K3_THINKING_LEVEL_MAP = {
  minimal: null,
  low: null,
  medium: null,
  high: null,
  xhigh: "max",
  max: "max",
} as const satisfies ThinkingLevelMap;

export type KimiThinkingParam =
  | { readonly type: "enabled"; readonly effort?: string }
  | {
      readonly type: "disabled";
    };

export function kimiThinking(
  level: ThinkingLevel | undefined,
  map?: ThinkingLevelMap,
): KimiThinkingParam {
  if (level === undefined) return { type: "disabled" };
  const effort = map?.[level];
  return typeof effort === "string" ? { type: "enabled", effort } : { type: "enabled" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type StreamSimpleFn = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

export interface KimiStreamDeps {
  readonly delegate: StreamSimpleFn;
}

type ProviderConfig = Parameters<ExtensionAPI["registerProvider"]>[1];
type ProviderModel = NonNullable<ProviderConfig["models"]>[number];

export function buildStreamSimpleKimi(deps: KimiStreamDeps): StreamSimpleFn {
  return (model, context, options) => {
    const wireModel = { ...model, api: "openai-completions" } as Model<Api>;
    const innerOnPayload = options?.onPayload;
    return deps.delegate(wireModel, context, {
      ...options,
      headers: {
        ...kimiIdentityHeaders(),
        ...options?.headers,
      } as NonNullable<SimpleStreamOptions["headers"]>,
      onPayload: async (payload, payloadModel) => {
        // A copy: the payload belongs to the caller, and the next handler in
        // the chain is entitled to see what it was given.
        let next: unknown = payload;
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

export const KIMI_MODELS: ProviderModel[] = [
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

export function kimiWireConfig(): Omit<ProviderConfig, "oauth"> {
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
