import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const aiandProvider = defineChatProvider({
  id: "aiand",
  label: "ai&",
  endpoint: "https://api.aiand.com/v1/chat/completions",
  modelsUrl: "https://api.aiand.com/v1/models",
  options: { service: "aiand" },
  auth: { envKeys: ["AIAND_API_KEY"], key: "required" },
  models: [
    builtInModel("qwen/qwen3.6-27b", {
      name: "Qwen3.6 27B",
      contextWindow: 262_144,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("deepseek-ai/deepseek-v4-flash", {
      name: "DeepSeek V4 Flash",
      contextWindow: 1_000_000,
      reasoning: effortLadder("low", "medium", "high"),
      pricing: { input: 0.15, output: 0.25 },
    }),
    builtInModel("moonshotai/kimi-k2.7-code", { name: "Kimi K2.7 Code" }),
  ],
  quirks: [
    "the listing is scoped to the organisation and is authoritative once reachable",
    "reasoning arrives as reasoning_content or reasoning; both are accepted",
  ],
});
