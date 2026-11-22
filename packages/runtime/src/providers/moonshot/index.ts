import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const moonshotProvider = defineChatProvider({
  id: "moonshot",
  label: "Moonshot (Kimi)",
  endpoint: "https://api.moonshot.ai/v1/chat/completions",
  modelsUrl: "https://api.moonshot.ai/v1/models",
  // K2.7 Code requires enabled, preserved thinking; K3 takes reasoningEffort instead.
  options: {
    service: "moonshot",
    moonshot: {
      thinking: { type: "enabled", keep: "all" },
      maxCompletionTokens: 32_768,
      responseMode: "sse",
      cacheWriteTtl: "5m",
    },
  },
  auth: { envKeys: ["MOONSHOT_API_KEY", "KIMI_API_KEY"], key: "required" },
  models: [
    builtInModel("kimi-k2.7-code", { name: "Kimi K2.7 Code", contextWindow: 262_144 }),
    builtInModel("kimi-k2.7-code-highspeed", {
      name: "Kimi K2.7 Code High-speed",
      contextWindow: 262_144,
    }),
    builtInModel("kimi-k2.6", { name: "Kimi K2.6", contextWindow: 262_144 }),
    builtInModel("kimi-k3", {
      name: "Kimi K3",
      contextWindow: 1_048_576,
      reasoning: effortLadder("low", "high", "max"),
    }),
  ],
  quirks: [
    "only documented models are accepted; max_completion_tokens is capped per model and always sent",
    "K2 models take a thinking object, K3 takes reasoning_effort; never both",
    "reasoning_content is required for K2.7 Code and replayed; implicit prompt cache with a write TTL",
  ],
});
