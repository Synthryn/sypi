import { defineChatProvider } from "../_shared/chat-provider.ts";

export const sambanovaProvider = defineChatProvider({
  id: "sambanova",
  label: "SambaNova",
  endpoint: "https://api.sambanova.ai/v1/chat/completions",
  modelsUrl: "https://api.sambanova.ai/v1/models",
  options: { service: "sambanova" },
  auth: { envKeys: ["SAMBANOVA_API_KEY"], key: "required" },
  defaultModel: "DeepSeek-V3.1",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: ["reasoning streams in delta.reasoning_content"],
});
