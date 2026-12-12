import { defineChatProvider } from "../_shared/chat-provider.ts";

export const syntheticProvider = defineChatProvider({
  id: "synthetic",
  label: "Synthetic",
  endpoint: "https://api.synthetic.new/openai/v1/chat/completions",
  modelsUrl: "https://api.synthetic.new/openai/v1/models",
  options: { service: "synthetic" },
  auth: { envKeys: ["SYNTHETIC_API_KEY"], key: "required" },
  defaultModel: "hf:zai-org/GLM-4.6",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: ["open-weight models addressed by Hugging Face style ids"],
});
