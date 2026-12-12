import { defineChatProvider } from "../_shared/chat-provider.ts";

export const aiandProvider = defineChatProvider({
  id: "aiand",
  label: "ai&",
  endpoint: "https://api.aiand.com/v1/chat/completions",
  modelsUrl: "https://api.aiand.com/v1/models",
  options: { service: "aiand" },
  auth: { envKeys: ["AIAND_API_KEY"], key: "required" },
  defaultModel: "qwen/qwen3.6-27b",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "the listing is scoped to the organisation and is authoritative once reachable",
    "reasoning arrives as reasoning_content or reasoning; both are accepted",
  ],
});
