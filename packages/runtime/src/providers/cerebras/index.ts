import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const cerebrasProvider = defineChatProvider({
  id: "cerebras",
  label: "Cerebras",
  endpoint: "https://api.cerebras.ai/v1/chat/completions",
  modelsUrl: "https://api.cerebras.ai/v1/models",
  options: { service: "cerebras" },
  auth: { envKeys: ["CEREBRAS_API_KEY"], key: "required" },
  models: [
    builtInModel("gpt-oss-120b", {
      name: "GPT-OSS 120B",
      contextWindow: 131_072,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("qwen-3.8-27b", {
      name: "Qwen 3.8 27B",
      reasoning: effortLadder("none", "low", "medium", "high"),
    }),
    builtInModel("gemma-4-31b", { name: "Gemma 4 31B", vision: true }),
    builtInModel("kimi-k2.7-code", { name: "Kimi K2.7 Code" }),
  ],
  quirks: [
    "reasoning_format parsed is always sent for documented models; reasoning streams in delta.reasoning",
    "no stream_options: usage arrives on the final chunk only when the host sends it",
    "empty choices, null role/tool fields and a missing terminal delta are tolerated",
    "Qwen 3.8 tools get a strict-schema projection; other tools are sent as given",
  ],
});
