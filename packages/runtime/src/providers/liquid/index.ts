import { defineChatProvider } from "../_shared/chat-provider.ts";

/** Liquid API, OpenAI-compatible chat: https://docs.liquid.ai/api/guides/text-generation */
export const liquidProvider = defineChatProvider({
  id: "liquid",
  label: "Liquid AI",
  endpoint: "https://api.liquid.ai/openai/v1/chat/completions",
  modelsUrl: "https://api.liquid.ai/openai/v1/models",
  options: { service: "liquid" },
  auth: { envKeys: ["LIQUID_API_KEY"], key: "required" },
  defaultModel: "lfm2.5-24b-a2b",
  catalogs: { "pi.dev": null },
  quirks: [
    "chat models only; the decision models (d1.x) answer typed questions on a separate endpoint and are not offered",
    "audio models answer speech, which this route does not take, and are not offered",
    "the listing is scoped to the organisation and is authoritative once reachable",
  ],
});
