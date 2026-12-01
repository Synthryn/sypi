import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

/** Scaleway Generative APIs, serverless catalogue: https://www.scaleway.com/en/docs/generative-apis/model-capabilities/supported-models/ */
export const scalewayProvider = defineChatProvider({
  id: "scaleway",
  label: "Scaleway",
  endpoint: "https://api.scaleway.ai/v1/chat/completions",
  modelsUrl: "https://api.scaleway.ai/v1/models",
  options: { service: "scaleway" },
  auth: { envKeys: ["SCW_SECRET_KEY", "SCALEWAY_API_KEY"], key: "required" },
  models: [
    builtInModel("glm-5.3", { name: "GLM 5.3", contextWindow: 256_000 }),
    builtInModel("deepseek-v4.1-flash-1017", {
      name: "DeepSeek V4.1 Flash 1017",
      contextWindow: 256_000,
      vision: true,
    }),
    builtInModel("qwen3.8-27b", {
      name: "Qwen3.8 27B",
      contextWindow: 256_000,
      maxOutputTokens: 32_000,
      vision: true,
      reasoning: effortLadder("low", "medium", "xhigh"),
    }),
    builtInModel("qwen3.6-35b-a3b", {
      name: "Qwen3.6 35B A3B",
      contextWindow: 256_000,
      maxOutputTokens: 32_000,
      vision: true,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("qwen3.5-397b-a17b", {
      name: "Qwen3.5 397B A17B",
      contextWindow: 250_000,
      maxOutputTokens: 16_000,
      vision: true,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("gemma-4-26b-a4b-it", {
      name: "Gemma 4 26B A4B",
      contextWindow: 256_000,
      maxOutputTokens: 32_000,
      vision: true,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("mistral-medium-3.5-128b", {
      name: "Mistral Medium 3.5 128B",
      contextWindow: 180_000,
      vision: true,
    }),
    builtInModel("gpt-oss-120b", { name: "gpt-oss 120b", contextWindow: 128_000 }),
    builtInModel("llama-3.3-70b-instruct", { name: "Llama 3.3 70B", contextWindow: 100_000 }),
  ],
  quirks: [
    "reasoning streams in delta.reasoning; delta.reasoning_content is accepted too",
    "the key-protected model listing is the serverless catalogue and is authoritative once reachable",
    "a retired model id is routed to its successor by the host (glm-5.2 to glm-5.3)",
  ],
});
