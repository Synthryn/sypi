import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

/** Liquid API, OpenAI-compatible chat: https://docs.liquid.ai/api/guides/text-generation */
export const liquidProvider = defineChatProvider({
  id: "liquid",
  label: "Liquid AI",
  endpoint: "https://api.liquid.ai/openai/v1/chat/completions",
  modelsUrl: "https://api.liquid.ai/openai/v1/models",
  options: { service: "liquid" },
  auth: { envKeys: ["LIQUID_API_KEY"], key: "required" },
  models: [
    builtInModel("lfm2.5-24b-a2b", { name: "LFM2.5 24B A2B", contextWindow: 128_000 }),
    builtInModel("lfm3-1.7b", { name: "LFM3 1.7B", contextWindow: 128_000 }),
    builtInModel("lfm3-vl-2b", { name: "LFM3 VL 2B", contextWindow: 128_000, vision: true }),
  ],
  quirks: [
    "chat models only; the decision models (d1.x) answer typed questions on a separate endpoint and are not offered",
    "audio models answer speech, which this route does not take, and are not offered",
    "the listing is scoped to the organisation and is authoritative once reachable",
  ],
});
