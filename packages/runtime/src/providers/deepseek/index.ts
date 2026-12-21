import { defineChatProvider } from "../_shared/chat-provider.ts";
import { parseOpenAiCompatibleModels } from "../_shared/openai-models.ts";

/** The host's listing names models but no window; every DeepSeek model reads this many tokens. */
const CONTEXT_WINDOW = 1_000_000;

export const deepseekProvider = defineChatProvider({
  id: "deepseek",
  label: "DeepSeek",
  // The host serves chat without a /v1 prefix.
  endpoint: "https://api.deepseek.com/chat/completions",
  modelsUrl: "https://api.deepseek.com/models",
  parseModels: (json) =>
    parseOpenAiCompatibleModels(json)?.map((model) => ({
      ...model,
      contextWindow: model.contextWindow ?? CONTEXT_WINDOW,
    })),
  options: { service: "deepseek" },
  auth: { envKeys: ["DEEPSEEK_API_KEY"], key: "required" },
  defaultModel: "deepseek-v4-pro",
  quirks: [
    "requests carry thinking {type} and reasoning_effort (high by default, none when off)",
    "reasoning_content is required when thinking is on and replayed in history",
  ],
});
