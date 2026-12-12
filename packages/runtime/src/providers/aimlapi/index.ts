import { defineChatProvider } from "../_shared/chat-provider.ts";

export const aimlapiProvider = defineChatProvider({
  id: "aimlapi",
  label: "AIML API",
  endpoint: "https://api.aimlapi.com/v1/chat/completions",
  modelsUrl: "https://api.aimlapi.com/v1/models",
  options: { service: "aimlapi" },
  auth: { envKeys: ["AIMLAPI_API_KEY"], key: "required" },
  defaultModel: "gpt-5.5-2026-04-23",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "an aggregator: model ids span vendors and the listing is authoritative",
    "reasoning streams in delta.reasoning_content",
  ],
});
