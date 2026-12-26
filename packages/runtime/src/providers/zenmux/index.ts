import { defineChatProvider } from "../_shared/chat-provider.ts";

export const zenmuxProvider = defineChatProvider({
  id: "zenmux",
  label: "ZenMux",
  endpoint: "https://zenmux.ai/api/v1/chat/completions",
  modelsUrl: "https://zenmux.ai/api/v1/models",
  options: { service: "zenmux" },
  auth: { envKeys: ["ZENMUX_API_KEY"], key: "required" },
  defaultModel: "anthropic/claude-sonnet-5.6",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: ["an aggregator: model ids span vendors and the listing is authoritative"],
});
