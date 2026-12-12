import { defineChatProvider } from "../_shared/chat-provider.ts";

/** Scaleway Generative APIs, serverless catalogue: https://www.scaleway.com/en/docs/generative-apis/model-capabilities/supported-models/ */
export const scalewayProvider = defineChatProvider({
  id: "scaleway",
  label: "Scaleway",
  endpoint: "https://api.scaleway.ai/v1/chat/completions",
  modelsUrl: "https://api.scaleway.ai/v1/models",
  options: { service: "scaleway" },
  auth: { envKeys: ["SCW_SECRET_KEY", "SCALEWAY_API_KEY"], key: "required" },
  defaultModel: "glm-5.3",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "reasoning streams in delta.reasoning; delta.reasoning_content is accepted too",
    "the key-protected model listing is the serverless catalogue and is authoritative once reachable",
    "a retired model id is routed to its successor by the host (glm-5.2 to glm-5.3)",
  ],
});
