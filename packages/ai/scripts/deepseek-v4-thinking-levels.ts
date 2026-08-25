import type { Api, Model } from "../src/types.ts";

type ThinkingLevelMap = NonNullable<Model<Api>["thinkingLevelMap"]>;

const DIRECT_DEEPSEEK_V4_THINKING_LEVEL_MAP = {
  minimal: null,
  low: null,
  medium: null,
  high: "high",
  max: "max",
} as const satisfies ThinkingLevelMap;

const GATEWAY_DEEPSEEK_V4_THINKING_LEVEL_MAP = {
  minimal: null,
  low: null,
  medium: "medium",
  high: "high",
  max: "max",
} as const satisfies ThinkingLevelMap;

const OPENROUTER_DEEPSEEK_V4_THINKING_LEVEL_MAP = {
  ...GATEWAY_DEEPSEEK_V4_THINKING_LEVEL_MAP,
  xhigh: "xhigh",
  max: null,
} as const satisfies ThinkingLevelMap;

const DEEPSEEK_V4_MEDIUM_GATEWAY_PROVIDERS = new Set([
  "opencode",
  "opencode-go",
  "qwen-token-plan",
  "qwen-token-plan-cn",
]);

export function getDeepSeekV4ThinkingLevelMap(
  model: Pick<Model<Api>, "api" | "id" | "provider">,
): ThinkingLevelMap | undefined {
  if (model.api !== "openai-completions" || !model.id.includes("deepseek-v4")) {
    return undefined;
  }
  if (model.provider === "deepseek") return DIRECT_DEEPSEEK_V4_THINKING_LEVEL_MAP;
  if (model.provider === "openrouter") return OPENROUTER_DEEPSEEK_V4_THINKING_LEVEL_MAP;
  if (DEEPSEEK_V4_MEDIUM_GATEWAY_PROVIDERS.has(model.provider)) {
    return GATEWAY_DEEPSEEK_V4_THINKING_LEVEL_MAP;
  }
  return undefined;
}
