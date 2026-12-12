import { defineChatProvider } from "../_shared/chat-provider.ts";

export const parasailProvider = defineChatProvider({
  id: "parasail",
  label: "Parasail",
  endpoint: "https://api.parasail.io/v1/chat/completions",
  modelsUrl: "https://api.parasail.io/v1/models",
  options: { service: "parasail" },
  auth: { envKeys: ["PARASAIL_API_KEY"], key: "required" },
  defaultModel: "parasail-kimi-k2-instruct",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: ["reasoning streams in delta.reasoning_content"],
});
