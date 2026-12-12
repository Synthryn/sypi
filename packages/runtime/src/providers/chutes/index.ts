import { defineChatProvider } from "../_shared/chat-provider.ts";

export const chutesProvider = defineChatProvider({
  id: "chutes",
  label: "Chutes",
  endpoint: "https://llm.chutes.ai/v1/chat/completions",
  modelsUrl: "https://llm.chutes.ai/v1/models",
  options: { service: "chutes" },
  auth: { envKeys: ["CHUTES_API_KEY"], key: "required" },
  defaultModel: "deepseek-ai/DeepSeek-V3.1",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: ["a decentralised inference marketplace; the listing is authoritative"],
});
