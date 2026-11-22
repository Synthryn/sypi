import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const kiloProvider = defineChatProvider({
  id: "kilo",
  label: "Kilo Gateway",
  endpoint: "https://api.kilo.ai/api/gateway/chat/completions",
  modelsUrl: "https://api.kilo.ai/api/gateway/models",
  options: { service: "kilo" },
  auth: { envKeys: ["KILO_API_KEY"], key: "required" },
  models: [builtInModel("anthropic/claude-sonnet-4.5", { name: "Claude Sonnet 4.5" })],
  quirks: [
    "model ids are <vendor>/<model>; the listing carries per-token prices",
    "reasoning arrives as reasoning_content or reasoning; both are accepted",
  ],
});
