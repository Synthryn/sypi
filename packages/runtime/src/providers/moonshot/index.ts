import { defineChatProvider } from "../_shared/chat-provider.ts";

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
  defaultModel: "kimi-k2.7-code",
  catalogs: { "models.dev": "moonshotai", "pi.dev": "moonshotai", openrouter: "moonshotai" },
  quirks: [
    "only documented models are accepted; max_completion_tokens is capped per model and always sent",
    "K2 models take a thinking object, K3 takes reasoning_effort; never both",
    "reasoning_content is required for K2.7 Code and replayed; implicit prompt cache with a write TTL",
  ],
});
