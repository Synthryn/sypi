import { defineChatProvider } from "../_shared/chat-provider.ts";

export const togetherProvider = defineChatProvider({
  id: "together",
  label: "Together AI",
  endpoint: "https://api.together.ai/v1/chat/completions",
  // The listing is a bare JSON array, not {data: []}.
  modelsUrl: "https://api.together.xyz/v1/models",
  options: { service: "together" },
  auth: { envKeys: ["TOGETHER_API_KEY"], key: "required" },
  defaultModel: "moonshotai/Kimi-K2.7-Code",
  catalogs: { "models.dev": "togetherai", "pi.dev": "together", openrouter: null },
  quirks: [
    "reasoning fields in chunks, choices or deltas are refused (fail closed)",
    "function tools are sent without strict mode; no stream_options and no reasoning controls",
    "the model listing is a bare array whose entries carry type and per-million pricing",
  ],
});
