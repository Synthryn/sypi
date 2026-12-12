import { defineChatProvider } from "../_shared/chat-provider.ts";

export const siliconflowProvider = defineChatProvider({
  id: "siliconflow",
  label: "SiliconFlow",
  endpoint: "https://api.siliconflow.com/v1/chat/completions",
  modelsUrl: "https://api.siliconflow.com/v1/models",
  options: { service: "siliconflow" },
  auth: { envKeys: ["SILICONFLOW_API_KEY"], key: "required" },
  defaultModel: "zai-org/GLM-5.1",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "international endpoint; the China endpoint is the separate siliconflow-cn provider",
    "reasoning streams in delta.reasoning_content; the listing is authoritative once reachable",
  ],
});
