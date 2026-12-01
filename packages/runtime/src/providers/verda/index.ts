import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

/** Verda Inference: https://docs.verda.com/inference/openai-compatibility/ */
export const verdaProvider = defineChatProvider({
  id: "verda",
  label: "Verda",
  endpoint: "https://inference.verda.com/v1/chat/completions",
  modelsUrl: "https://inference.verda.com/v1/models",
  options: { service: "verda" },
  auth: { envKeys: ["VERDA_INFERENCE_API_KEY"], key: "required" },
  models: [
    builtInModel("kimi-k3-1-pro", {
      name: "Kimi K3.1 Pro",
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
      vision: true,
      reasoning: effortLadder("low", "high", "max"),
    }),
    builtInModel("deepseek-4-1-flash-1017", {
      name: "DeepSeek V4.1 Flash 1017",
      contextWindow: 1_048_576,
      maxOutputTokens: 393_216,
      vision: true,
      reasoning: effortLadder("low", "high", "max"),
    }),
  ],
  quirks: [
    "an inference API key, not a Cloud API credential; a model must be enabled for the project first (403 subscription_required otherwise)",
    "the listing shows only the models the project can call and is authoritative once reachable",
    "a request without streaming times out after 60 seconds; a streamed one may run 20 minutes",
    "reasoning streams in delta.reasoning_content, counted against max_tokens",
  ],
});
